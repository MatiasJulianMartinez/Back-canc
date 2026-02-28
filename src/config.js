import "dotenv/config";

function required(name) {
  const v = process.env[name];
  if (!v) throw new Error(`Falta variable de entorno: ${name}`);
  return v;
}

export const config = {
  port: Number(process.env.PORT || 3001),
  corsOrigin: process.env.CORS_ORIGIN || "*",

  supabaseUrl: required("SUPABASE_URL"),
  supabaseServiceRoleKey: required("SUPABASE_SERVICE_ROLE_KEY"),

  mpAccessToken: required("MP_ACCESS_TOKEN"),

  frontUrl: process.env.FRONT_URL || "http://localhost:5173",
  publicApiUrl: process.env.PUBLIC_API_URL || `http://localhost:${process.env.PORT || 3001}`,

  reservasTable: process.env.RESERVAS_TABLE || "reservas",

  amountField: process.env.AMOUNT_FIELD || "",
  amountFallbacks: (process.env.AMOUNT_FALLBACKS || "monto_senia,precio_total,precio,amount,monto")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean),
};