# 验收记录

2026-12-01，Windows，Python 3.11.15，Node.js 24.14.1。

- 后端：31 项 pytest 通过，含六个节点故障参数化、黄金工期、随机 DAG、精确反链枚举、规则边界、SSE 续传、历史保留、重启恢复、写入失败原子性与独立分支完成。
- 静态检查：ruff check 与 domain 的 mypy --strict 通过。
- 前端：6 项 Vitest 通过；TypeScript 检查和 Vite 生产构建通过。
- 浏览器：实际点击评估和执行、1 worker 资源等待、5K 数据关键路径翻转、T2 熔断、T1↔T6 环检测与标红、风险等级筛选、分页、历史快照执行约束；正常流程无 JavaScript 异常，环用例返回预期 422。
- 视口：1440×900 桌面与 390×844 手机；手机 document.scrollWidth 等于视口宽度。小屏图表支持自身横向滚动。
- 干净启动：新建虚拟环境、独立 SQLite、预构建前端与默认数据，27.52 秒就绪，31.42 秒完成成功执行、3,000 笔扫描、13 笔命中、83,883,100 分风险金额校验。机器测量详见 clean-start.json。
- ZIP 复验：从实际交付包解压到独立目录并新建虚拟环境，28.37 秒就绪，32.37 秒完成同一完整流程；结果见 zip-start.json。最终压缩包逐文件读取并与工作区字节比较，CRC 校验通过。
- 交付包启动：直接解压 ZIP 到隔离目录，新建虚拟环境并初始化独立数据库，28.37 秒就绪、32.37 秒完成全部流程；工期 3,900 ms、真实执行 3,930 ms、13 笔命中及金额均通过断言。机器测量详见 zip-start.json。

复现命令：在 backend 执行 pytest、ruff check app tests、mypy --strict app/domain；在 frontend 执行 npm test、npm run typecheck、npm run build。完整隔离启动验证使用 python scripts/verify_clean.py，可加 --archive 指向交付压缩包。

GitHub Actions 已配置 Windows / Ubuntu 后端与 Node.js 前端验证流程。运行证据来自本地实际执行。
