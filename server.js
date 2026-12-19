const express = require("express");
const path = require("path");

const app = express();
const PORT = process.env.PORT || 3800; // next free port after gm-summary (3700)

app.disable("x-powered-by");

app.use("/api", require("./routes/api"));

// Titillium Web is self-hosted from the @fontsource package (same woff2 files and
// file names poc-cockpit bundles in /fonts) so the page makes zero external calls.
app.use(
  "/fonts",
  express.static(path.join(__dirname, "node_modules", "@fontsource", "titillium-web", "files"), {
    maxAge: "30d",
  })
);

// Chart.js is self-hosted too (the COO dashboard loaded it from cdnjs). Only the
// dist bundle is exposed, not the rest of node_modules.
app.use(
  "/vendor",
  express.static(path.join(__dirname, "node_modules", "chart.js", "dist"), { maxAge: "30d" })
);

// Only /public is served -- server code, lib/ and manifest.yaml are not reachable over HTTP.
app.use(express.static(path.join(__dirname, "public")));

app.listen(PORT, () => {
  console.log(`cco-summary listening on ${PORT}`);
});
