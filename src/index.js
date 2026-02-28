import express from "express";
import cors from "cors";
import { config } from "./config.js";
import { mpRouter } from "./routes/mp.js";

const app = express();

app.use(cors({ origin: config.corsOrigin === "*" ? true : config.corsOrigin }));
app.use(express.json({ limit: "1mb" }));

app.get("/health", (_req, res) => res.json({ ok: true }));

app.use("/mp", mpRouter);

app.listen(config.port, () => {
  console.log(`Backend MP escuchando en http://localhost:${config.port}`);
  console.log(`Webhook: ${config.publicApiUrl}/mp/webhook`);
});