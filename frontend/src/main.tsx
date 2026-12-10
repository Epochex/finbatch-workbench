import React from "react";
import ReactDOM from "react-dom/client";
import "@fontsource/jost/400.css";
import "@fontsource/jost/500.css";
import "@fontsource/jost/600.css";
import "@fontsource/jost/700.css";
import "@fontsource/ibm-plex-mono/400.css";
import "@fontsource/ibm-plex-mono/500.css";
import App from "./App";
import { currentWorkspace } from "./workspace";
import { WorkspaceRecovery } from "./WorkspaceBar";
import "./styles.css";
let workspaceError = "";
try { currentWorkspace(); }
catch (error) { workspaceError = error instanceof Error ? error.message : "请选择一个演示空间"; }
ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    {workspaceError ? <WorkspaceRecovery error={workspaceError} /> : <App />}
  </React.StrictMode>,
);
