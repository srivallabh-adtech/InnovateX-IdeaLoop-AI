// Light / dark theme. Loaded in <head> so the saved theme is set before the first paint.
// Any button with [data-theme-toggle] cycles Dark → Light → Same as Windows.
(() => {
  const KEY = "nexus-theme";
  const NEXT = { dark: "light", light: "system", system: "dark" };
  const LABEL = { dark: "Dark", light: "Light", system: "Same as Windows" };
  const ICON = { dark: "☾", light: "☀", system: "◐" };
  const mq = matchMedia("(prefers-color-scheme: light)");
  const mode = () => { const m = localStorage.getItem(KEY); return m === "light" || m === "system" ? m : "dark"; };
  const apply = () => {
    const m = mode();
    document.documentElement.dataset.theme = m === "light" || (m === "system" && mq.matches) ? "light" : "dark";
    document.querySelectorAll("[data-theme-toggle]").forEach((b) => {
      b.textContent = ICON[m];
      b.title = `Theme: ${LABEL[m]}. Click for ${LABEL[NEXT[m]]}`;
    });
  };
  apply();
  mq.addEventListener("change", apply);   // Windows switched between light and dark
  document.addEventListener("DOMContentLoaded", apply);
  document.addEventListener("click", (e) => {
    if (!e.target.closest("[data-theme-toggle]")) return;
    localStorage.setItem(KEY, NEXT[mode()]);
    apply();
  });
})();
