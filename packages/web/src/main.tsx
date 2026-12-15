import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import App from "./App.js";
import { I18nProvider } from "./i18n.js";
import "./index.css";
import { ThemeProvider } from "./theme.js";

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <ThemeProvider>
      <I18nProvider>
        <App />
      </I18nProvider>
    </ThemeProvider>
  </StrictMode>
);
