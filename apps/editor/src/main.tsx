import React from "react";
import ReactDOM from "react-dom/client";
import { App } from "./app/App";
import { crewDemoOf } from "./demo/crewDemo";
import { EditorStoreProvider } from "./state/editorStore";
import "./styles.css";

const draw = () => ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>
    <EditorStoreProvider>
      <App />
    </EditorStoreProvider>
  </React.StrictMode>,
);

const demo = crewDemoOf(window.location.search);
if (demo) void import("./demo/openCrewDemo").then(({ openCrewDemo }) => openCrewDemo(demo)).then(draw, (error: unknown) => {
  // The person's own project is not opened in its place: this address asked for the demo.
  document.getElementById("root")!.textContent = `${demo.lang === "en" ? "The demo did not open." : "데모를 열지 못했습니다."} ${error instanceof Error ? error.message : ""}`;
});
else draw();
