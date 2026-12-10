// Shared by the root layout (server) and the theme hook (client): no React imports here.
export type ThemeMode = "dark" | "light" | "system";
export const THEME_KEY = "nexus-theme";

/** Runs in <head> before the first paint: sets <html data-theme> from the saved choice (default dark). */
export const THEME_SCRIPT = `(function(){try{var m=localStorage.getItem("${THEME_KEY}")||"dark";var l=m==="light"||(m==="system"&&matchMedia("(prefers-color-scheme: light)").matches);document.documentElement.setAttribute("data-theme",l?"light":"dark")}catch(e){}})()`;
