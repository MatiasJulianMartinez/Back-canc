import express from "express";
import { supabase } from "../supabase.js";
import { config } from "../config.js";

export const mpRouter = express.Router();

/**
 * Utils
 */
function toNumber(v) {
  const n = Number(v);
  return Number.isFinite(n) ? n : NaN;
}

function pickAmount(reserva) {
  // 1) Campo principal configurado
  if (config.amountField && reserva?.[config.amountField] != null) {
    const n = toNumber(reserva[config.amountField]);
    if (n > 0) return { amount: n, field: config.amountField };
  }

  // 2) Fallbacks
  for (const f of config.amountFallbacks) {
    if (reserva?.[f] != null) {
      const n = toNumber(reserva[f]);
      if (n > 0) return { amount: n, field: f };
    }
  }

  return { amount: NaN, field: "" };
}

async function mpFetch(path, { method = "GET", body } = {}) {
  const resp = await fetch(`https://api.mercadopago.com${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${config.mpAccessToken}`,
      "Content-Type": "application/json",
    },
    body: body ? JSON.stringify(body) : undefined,
  });

  const data = await resp.json().catch(() => ({}));
  return { ok: resp.ok, status: resp.status, data };
}

/**
 * POST /mp/create-preference
 * body: { reserva_id: string | number }
 * return: { init_point, preference_id }
 */
mpRouter.post("/create-preference", async (req, res) => {
  try {
    const { reserva_id } = req.body || {};
    if (!reserva_id) {
      return res.status(400).json({ error: "reserva_id requerido" });
    }

    // 1) buscar reserva
    const { data: reserva, error } = await supabase
      .from(config.reservasTable)
      .select("*")
      .eq("id", reserva_id)
      .single();

    if (error || !reserva) {
      return res
        .status(404)
        .json({ error: "Reserva no encontrada", details: error?.message });
    }

    // Si ya está pagado, no generes otra preferencia
    if ((reserva.estado_pago || "").toLowerCase() === "pagado") {
      return res.status(409).json({ error: "La reserva ya está pagada" });
    }

    // 2) monto
    const { amount, field } = pickAmount(reserva);
    if (!Number.isFinite(amount) || amount <= 0) {
      return res.status(400).json({
        error: "Monto inválido en la reserva",
        hint: `Configura AMOUNT_FIELD o revisa campos: ${config.amountFallbacks.join(", ")}`,
      });
    }

    // ✅ MP exige HTTPS para back_urls y notification_url.
    // En local, NO mandamos back_urls/auto_return/notification_url.
    const publicApiBase = String(config.publicApiUrl || "").replace(/\/+$/, "");
    const frontBase = String(config.frontUrl || "").replace(/\/+$/, "");

    const isPublicHttps = publicApiBase.startsWith("https://");
    const isFrontHttps = frontBase.startsWith("https://");

    const preferenceBody = {
      items: [
        {
          title: `Reserva #${reserva_id}`,
          quantity: 1,
          unit_price: amount,
          currency_id: "ARS",
        },
      ],
      external_reference: String(reserva_id),

      // ✅ Solo incluir back_urls + auto_return si FRONT_URL es https
      ...(isFrontHttps
        ? {
            back_urls: {
              success: `${frontBase}/pago/success`,
              failure: `${frontBase}/pago/failure`,
              pending: `${frontBase}/pago/pending`,
            },
            auto_return: "approved",
          }
        : {}),

      // ✅ Solo incluir notification_url si PUBLIC_API_URL es https
      ...(isPublicHttps ? { notification_url: `${publicApiBase}/mp/webhook` } : {}),

      metadata: {
        reserva_id: String(reserva_id),
        amount_field: field,
      },
    };

    const mp = await mpFetch("/checkout/preferences", {
      method: "POST",
      body: preferenceBody,
    });

    if (!mp.ok) {
      return res.status(400).json({
        error: "Error creando preferencia",
        mp_status: mp.status,
        mp: mp.data,
        // Tip útil para el front (opcional)
        hint:
          "Si estás en localhost, MP puede rechazar back_urls/notification_url. Usá ngrok o deploy para URLs https.",
      });
    }

    // 4) guardar preference_id en la reserva
    const { error: upErr } = await supabase
      .from(config.reservasTable)
      .update({
        mp_preference_id: mp.data.id,
        mp_status: "preference_created",
        estado_pago: "pendiente",
      })
      .eq("id", reserva_id);

    if (upErr) {
      // no es fatal para el pago, pero conviene avisar
      return res.status(200).json({
        init_point: mp.data.init_point,
        preference_id: mp.data.id,
        warning: "Preferencia creada, pero no pude guardar mp_preference_id en Supabase",
        details: upErr.message,
      });
    }

    return res.json({
      init_point: mp.data.init_point,
      preference_id: mp.data.id,
    });
  } catch (e) {
    return res.status(500).json({ error: "Error interno", details: String(e) });
  }
});

/**
 * POST /mp/webhook
 * MP manda eventos (type=payment). Hay variantes en query/body.
 * Siempre responder 200 rápido para que MP no reintente infinitamente.
 */
mpRouter.post("/webhook", async (req, res) => {
  try {
    const type = req.query.type || req.body?.type;
    const paymentId = req.query["data.id"] || req.body?.data?.id;

    // Responder 200 siempre (MP reintenta si no)
    res.sendStatus(200);

    if (type !== "payment" || !paymentId) return;

    // 1) Consultar el pago real en MP
    const mpPay = await mpFetch(`/v1/payments/${paymentId}`);
    if (!mpPay.ok) return;

    const payment = mpPay.data;
    const reservaId = payment.external_reference;

    if (!reservaId) return;

    const status = (payment.status || "").toLowerCase(); // approved, rejected, pending...
    const nextEstado =
      status === "approved"
        ? "pagado"
        : status === "rejected" || status === "cancelled"
          ? "rechazado"
          : "pendiente";

    // 2) Actualizar reserva (idempotente: si llega 2 veces, sobreescribe igual)
    await supabase
      .from(config.reservasTable)
      .update({
        estado_pago: nextEstado,
        mp_payment_id: String(payment.id),
        mp_status: payment.status,
        mp_raw: payment,
      })
      .eq("id", reservaId);
  } catch (e) {
    console.error("[mp/webhook] error:", e);
  }
});