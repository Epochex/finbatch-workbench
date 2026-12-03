#include <algorithm>
#include <charconv>
#include <cstdint>
#include <cstring>
#include <limits>
#include <numeric>
#include <string_view>
#include <unordered_map>
#include <vector>

#ifdef _WIN32
#define EXPORT extern "C" __declspec(dllexport)
#else
#define EXPORT extern "C" __attribute__((visibility("default")))
#endif

// ABI 1: caller owns every input/output buffer; no Python objects or retained pointers.
EXPORT uint32_t finbatch_scanner_abi() noexcept { return 2; }

struct SplitKey {
    uint32_t account;
    std::string_view day;
    bool operator==(const SplitKey& other) const noexcept {
        return account == other.account && day == other.day;
    }
};
struct SplitHash {
    size_t operator()(const SplitKey& key) const noexcept {
        return std::hash<std::string_view>{}(key.day) ^ (size_t(key.account) * 0x9e3779b9U);
    }
};

// Return hit-row count; negative values indicate invalid input or allocation failure.
// Rule bits: R1=1, R2=2, R3=4, R4=8. Flags: TRANSFER=1, HIGH=2.
EXPORT int64_t finbatch_scan(
    uint64_t n, const int64_t* amounts, const double* times, const uint32_t* accounts,
    const char* const* trade_keys, const char* const* ids, const uint8_t* flags,
    uint32_t* output_indices, uint8_t* output_masks) noexcept {
    if (n == 0) return 0;
    if (n > std::numeric_limits<uint32_t>::max() || !amounts || !times || !accounts ||
        !trade_keys || !ids || !flags || !output_indices || !output_masks) return -1;
    try {
        std::vector<uint8_t> masks(n, 0);
        std::unordered_map<SplitKey, std::vector<uint32_t>, SplitHash> splits;
        for (uint32_t i = 0; i < n; ++i) {
            if (!trade_keys[i] || !ids[i]) return -1;
            if (amounts[i] >= 50000000) masks[i] |= 1;
            if ((flags[i] & 2) && amounts[i] >= 20000000) masks[i] |= 2;
            if ((flags[i] & 1) && amounts[i] >= 4500000 && amounts[i] < 5000000) {
                const std::string_view time(trade_keys[i]);
                splits[{accounts[i], time.substr(0, 10)}].push_back(i);
            }
        }
        for (const auto& entry : splits) {
            if (entry.second.size() >= 3)
                for (uint32_t i : entry.second) masks[i] |= 4;
        }
        std::vector<uint32_t> order(n);
        std::iota(order.begin(), order.end(), 0);
        std::sort(order.begin(), order.end(), [&](uint32_t a, uint32_t b) {
            if (accounts[a] != accounts[b]) return accounts[a] < accounts[b];
            const int time_cmp = std::strcmp(trade_keys[a], trade_keys[b]);
            if (time_cmp != 0) return time_cmp < 0;
            const int id_cmp = std::strcmp(ids[a], ids[b]);
            return id_cmp != 0 ? id_cmp < 0 : a < b;
        });
        for (size_t begin = 0; begin < n;) {
            size_t end = begin + 1;
            while (end < n && accounts[order[end]] == accounts[order[begin]]) ++end;
            std::vector<int64_t> coverage(end - begin + 1, 0);
            size_t left = begin;
            for (size_t right = begin; right < end; ++right) {
                while (times[order[right]] - times[order[left]] > 600.0) ++left;
                if (right - left + 1 >= 8) {
                    ++coverage[left - begin];
                    --coverage[right - begin + 1];
                }
            }
            int64_t active = 0;
            for (size_t at = begin; at < end; ++at) {
                active += coverage[at - begin];
                if (active > 0) masks[order[at]] |= 8;
            }
            begin = end;
        }
        // Match reference semantics even when a caller supplies duplicate transaction IDs.
        std::unordered_map<std::string_view, uint8_t> combined;
        combined.reserve(n);
        for (uint32_t i = 0; i < n; ++i) combined[ids[i]] |= masks[i];
        order.clear();
        for (uint32_t i = 0; i < n; ++i) {
            masks[i] = combined[ids[i]];
            if (masks[i]) order.push_back(i);
        }
        std::sort(order.begin(), order.end(), [&](uint32_t a, uint32_t b) {
            const int cmp = std::strcmp(ids[a], ids[b]);
            return cmp != 0 ? cmp < 0 : a < b;
        });
        for (size_t i = 0; i < order.size(); ++i) {
            output_indices[i] = order[i];
            output_masks[i] = masks[order[i]];
        }
        return static_cast<int64_t>(order.size());
    } catch (...) {
        return -2;
    }
}

// Canonical timezone-aware ISO timestamps; other forms use Python's full ISO parser.
static bool timestamp(std::string_view s, double& out) noexcept {
    if (s.size() < 25 || s[4] != '-' || s[7] != '-' || s[10] != 'T' || s[13] != ':' || s[16] != ':') return false;
    auto number = [&](size_t at, size_t count) {
        int value = 0;
        for (size_t i = at; i < at + count; ++i) {
            if (s[i] < '0' || s[i] > '9') return -1;
            value = value * 10 + s[i] - '0';
        }
        return value;
    };
    int year = number(0, 4), month = number(5, 2), day = number(8, 2);
    const int hour = number(11, 2), minute = number(14, 2), second = number(17, 2);
    if (year < 1970 || year > 2100 || month < 1 || month > 12 || day < 1 ||
        hour < 0 || hour > 23 || minute < 0 || minute > 59 || second < 0 || second > 59) return false;
    const bool leap = year % 4 == 0 && (year % 100 != 0 || year % 400 == 0);
    const int lengths[] = {31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31};
    if (day > lengths[month - 1]) return false;
    size_t at = 19;
    int micros = 0, digits = 0;
    if (s[at] == '.') {
        ++at;
        while (at < s.size() && s[at] >= '0' && s[at] <= '9') {
            if (++digits > 6) return false;
            micros = micros * 10 + s[at++] - '0';
        }
        if (digits == 0) return false;
        while (digits++ < 6) micros *= 10;
    }
    if (at + 6 != s.size() || (s[at] != '+' && s[at] != '-') || s[at + 3] != ':') return false;
    const int zone_hour = number(at + 1, 2), zone_minute = number(at + 4, 2);
    if (zone_hour < 0 || zone_hour > 23 || zone_minute < 0 || zone_minute > 59) return false;
    const int offset = (s[at] == '+' ? 1 : -1) * (zone_hour * 3600 + zone_minute * 60);
    // Gregorian civil date to epoch days, using the 400-year cycle.
    year -= month <= 2;
    const int era = year / 400, yoe = year - era * 400;
    const int doy = (153 * (month + (month > 2 ? -3 : 9)) + 2) / 5 + day - 1;
    const int64_t days = int64_t(era) * 146097 + yoe * 365 + yoe / 4 - yoe / 100 + doy - 719468;
    const int64_t whole = days * 86400 + hour * 3600 + minute * 60 + second - offset;
    out = static_cast<double>(whole * 1000000 + micros) / 1000000.0;
    return true;
}

// Six NUL-delimited UTF-8 fields per row: ID, account, type, risk, ISO time, cents.
// -3 requests reference parsing (e.g. embedded NUL, noncanonical date); errors remain errors.
EXPORT int64_t finbatch_scan_rows(const char* data, uint64_t length, uint32_t n,
                                  uint32_t* output_indices, uint8_t* output_masks) noexcept {
    if (n == 0) return length == 0 ? 0 : -3;
    if (!data || !output_indices || !output_masks) return -1;
    try {
        std::vector<int64_t> amounts(n);
        std::vector<double> times(n);
        std::vector<uint32_t> accounts(n);
        std::vector<uint8_t> flags(n);
        std::vector<const char*> trades(n), ids(n);
        std::unordered_map<std::string_view, uint32_t> codes;
        size_t cursor = 0;
        for (uint32_t i = 0; i < n; ++i) {
            std::string_view fields[6];
            for (auto& field : fields) {
                if (cursor >= length) return -3;
                const char* begin = data + cursor;
                const auto* end = static_cast<const char*>(std::memchr(begin, 0, length - cursor));
                if (!end) end = data + length;
                field = std::string_view(begin, size_t(end - begin));
                cursor = size_t(end - data) + (end < data + length ? 1 : 0);
            }
            ids[i] = fields[0].data();
            accounts[i] = codes.emplace(fields[1], static_cast<uint32_t>(codes.size())).first->second;
            flags[i] = (fields[2] == "TRANSFER" ? 1 : 0) | (fields[3] == "HIGH" ? 2 : 0);
            trades[i] = fields[4].data();
            if (!timestamp(fields[4], times[i])) return -3;
            const auto parsed = std::from_chars(fields[5].data(), fields[5].data() + fields[5].size(), amounts[i]);
            if (parsed.ptr != fields[5].data() + fields[5].size()) return -3;
            if (parsed.ec == std::errc::result_out_of_range)
                amounts[i] = fields[5].front() == '-' ? 0 : 50000000;
            else if (parsed.ec != std::errc{}) return -3;
        }
        if (cursor != length) return -3;
        return finbatch_scan(n, amounts.data(), times.data(), accounts.data(), trades.data(), ids.data(),
                             flags.data(), output_indices, output_masks);
    } catch (...) {
        return -2;
    }
}
