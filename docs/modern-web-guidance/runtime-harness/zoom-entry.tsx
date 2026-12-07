import { createRoot } from "react-dom/client";
import ZoomImage from "@/components/prism/docs/ZoomImage";
const PX = "data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' width='40' height='30'><rect width='40' height='30' fill='red'/></svg>";
createRoot(document.getElementById("root")!).render(
  <div>
    <button id="before">before</button>
    <ZoomImage src={PX} alt="" />
    <ZoomImage src={PX} alt="Architecture diagram" />
    <button id="after">after</button>
  </div>
);
