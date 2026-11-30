import "./theme.css";
import { ReactFlowProvider } from "@xyflow/react";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { EditorPage } from "../pages/editor";

createRoot(document.getElementById("root")!).render(
  <StrictMode><ReactFlowProvider><EditorPage /></ReactFlowProvider></StrictMode>,
);
