import { createRoot } from "react-dom/client";
import PrismFrame from "@/components/prism/PrismFrame";
createRoot(document.getElementById("root")!).render(
  <PrismFrame sidebar={<nav aria-label="PRISM"><a href="/prism">All</a><a href="/prism/authored">Authored</a><button type="button">Theme</button></nav>}>
    <h1>Pull Request List</h1><p className="text-sm text-slate-500">Muted subtitle directly on the page.</p><a href="/x" id="first-in-main">first link in main</a>
  </PrismFrame>
);
