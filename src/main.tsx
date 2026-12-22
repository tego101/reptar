import { createRoot } from "react-dom/client";
import App from "./App";
import { trackKeyboard } from "./writing";
import "./styles.css";

// Excalidraw loads its fonts from here instead of a CDN (works offline / on a tailnet).
(window as any).EXCALIDRAW_ASSET_PATH = "/excalidraw-assets/";

if (import.meta.env.PROD && "serviceWorker" in navigator) navigator.serviceWorker.register("/sw.js").catch(() => {});

trackKeyboard();

createRoot(document.getElementById("root")!).render(<App />);
