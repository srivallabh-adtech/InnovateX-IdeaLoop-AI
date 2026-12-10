// Offline build (npm run dist:offline): the standard build plus llama.cpp and the Qwen2.5-Coder-3B model
// (~2 GB, fetched into desktop/runtime by fetch-ai.js), so "Built-in" works with no download at all.
// Only needed for PCs that must run the coding agent without the Nexus server's AI.
const base = require("./package.json").build;

module.exports = {
  ...base,
  extraResources: [
    ...base.extraResources,
    {
      from: "runtime/llama",
      to: "runtime/llama",
      filter: ["llama-server.exe", "llama-server-impl.dll", "llama-common.dll", "llama.dll", "mtmd.dll", "ggml*.dll", "libomp.dll", "LICENSE*"],
    },
    { from: "runtime/models", to: "runtime/models", filter: ["*.gguf"] },
  ],
  compression: "store",   // the model does not compress; storing it keeps the build fast
  artifactName: "Nexus-Desktop-${version}-win-x64-offline.${ext}",
};
