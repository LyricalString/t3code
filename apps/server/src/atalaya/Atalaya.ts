import {
  type AtalayaCapacity,
  AtalayaOrderError,
  type AtalayaOrderInput,
  type AtalayaOrderResult,
  type AtalayaSetupStep,
} from "@t3tools/contracts/atalaya";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";

/** Atalaya, the capacity portal on the same machine. It answers loopback only and accepts no other origin. */
const ORIGIN = "http://127.0.0.1:4700";
const READ_TIMEOUT = "4 seconds";
const ORDER_TIMEOUT = "15 seconds";

export class Atalaya extends Context.Service<
  Atalaya,
  {
    /** Null when this machine has no Atalaya, or it does not answer. */
    readonly read: Effect.Effect<AtalayaCapacity | null>;
    /** Queues an order; its outcome shows up in `read` as `order`. */
    readonly order: (
      input: AtalayaOrderInput,
    ) => Effect.Effect<AtalayaOrderResult, AtalayaOrderError>;
  }
>()("t3/atalaya/Atalaya") {}

// Only what the clients show: the reply also names accounts and carries other machines' orders.
const VerdaReply = Schema.Struct({
  local: Schema.Struct({
    disponible: Schema.Boolean,
    estado: Schema.Literals(["apagada", "buscando", "preparando", "lista", "sin_vigilante"]),
    trabajoEn: Schema.Literals(["mac", "nube"]),
    ci: Schema.Struct({
      auto: Schema.Boolean,
      fijo: Schema.NullOr(Schema.Number),
      cola: Schema.NullOr(Schema.Number),
    }),
    fin: Schema.NullOr(Schema.Number),
    eurHora: Schema.NullOr(Schema.Number),
    cajas: Schema.Array(
      Schema.Struct({
        vcpus: Schema.Number,
        ci: Schema.Number,
        lista: Schema.Boolean,
        desde: Schema.NullOr(Schema.Number),
        // An older Atalaya does not send it.
        paso: Schema.optional(
          Schema.NullOr(
            Schema.Struct({ paso: Schema.Number, pasos: Schema.Number, clave: Schema.String }),
          ),
        ),
        recursos: Schema.Array(
          Schema.Struct({
            nombre: Schema.String,
            pct: Schema.NullOr(Schema.Number),
            alto: Schema.Boolean,
          }),
        ),
      }),
    ),
    trabajos: Schema.Array(
      Schema.Struct({
        worktree: Schema.NullOr(Schema.String),
        orden: Schema.NullOr(Schema.String),
        desde: Schema.NullOr(Schema.Number),
      }),
    ),
  }),
  coste: Schema.Struct({ iva: Schema.Number }),
  ordenes: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      nombre: Schema.String,
      estado: Schema.Literals(["en_cola", "ejecutando", "hecho", "fallo"]),
      detalle: Schema.NullOr(Schema.String),
    }),
  ),
});
type VerdaReply = typeof VerdaReply.Type;

const decodeVerdaReply = Schema.decodeUnknownEffect(VerdaReply);
const decodeOrderReply = Schema.decodeUnknownEffect(
  Schema.Struct({ orden: Schema.Struct({ id: Schema.String }) }),
);
const decodeRefusal = Schema.decodeUnknownEffect(Schema.Struct({ mensaje: Schema.String }));

const STATES = {
  apagada: "off",
  buscando: "searching",
  preparando: "preparing",
  lista: "ready",
  sin_vigilante: "unsupervised",
} as const;
const ORDER_STATES = {
  en_cola: "pending",
  ejecutando: "pending",
  hecho: "done",
  fallo: "failed",
} as const;
const SETUP_STEPS: Record<string, AtalayaSetupStep> = {
  arranque: "boot",
  docker: "docker",
  herramientas: "tools",
  navegador: "browser",
  sql: "database",
};
const RESOURCES = [
  ["cpu", "CPU"],
  ["memory", "memoria"],
  ["disk", "disco"],
] as const;

function toCapacity({ local, coste, ordenes }: VerdaReply): AtalayaCapacity | null {
  if (!local.disponible) return null;
  const ready = local.cajas.filter((box) => box.lista);
  const order = ordenes.find((entry) => entry.nombre === "local");
  return {
    state: STATES[local.estado],
    workOn: local.trabajoEn === "mac" ? "mac" : "cloud",
    totalVcpus: ready.reduce((sum, box) => sum + box.vcpus, 0),
    ciVcpus: ready.reduce((sum, box) => sum + box.ci, 0),
    machines: local.cajas.map((box) => ({
      vcpus: box.vcpus,
      ciVcpus: box.ci,
      ready: box.lista,
      setup: box.paso
        ? {
            step: box.paso.paso,
            steps: box.paso.pasos,
            kind: SETUP_STEPS[box.paso.clave] ?? null,
            startedAt: box.desde,
          }
        : null,
    })),
    split: local.ci.auto ? "auto" : (local.ci.fijo ?? 0),
    ciQueue: local.ci.cola,
    endsAt: local.fin,
    eurPerHour: local.eurHora === null ? null : local.eurHora * (1 + coste.iva),
    resources: RESOURCES.flatMap(([kind, name]) => {
      const readings = local.cajas
        .flatMap((box) => box.recursos)
        .filter((reading) => reading.nombre.toLowerCase() === name.toLowerCase());
      const percents = readings.flatMap(({ pct }) => (pct === null ? [] : [pct]));
      return percents.length === 0
        ? []
        : [{ kind, percent: Math.max(...percents), high: readings.some(({ alto }) => alto) }];
    }),
    jobs: local.trabajos.map((job) => ({
      worktree: job.worktree,
      command: job.orden,
      startedAt: job.desde,
    })),
    order:
      order === undefined
        ? null
        : { id: order.id, state: ORDER_STATES[order.estado], detail: order.detalle },
  };
}

const orderBody = (input: AtalayaOrderInput) =>
  input._tag === "Extend"
    ? { accion: "local-ampliar", hasta: input.endsAt }
    : { accion: "local-ci", vcpus: input.ciVcpus };

const make = Effect.gen(function* () {
  const http = yield* HttpClient.HttpClient;

  const send = (request: HttpClientRequest.HttpClientRequest) =>
    http
      .execute(request)
      .pipe(
        Effect.provideService(FetchHttpClient.RequestInit, { redirect: "error" }),
        Effect.provideService(HttpClient.TracerPropagationEnabled, false),
      );

  const read = Effect.fn("Atalaya.read")(
    function* () {
      const response = yield* send(HttpClientRequest.get(`${ORIGIN}/api/verda`));
      return toCapacity(yield* decodeVerdaReply(yield* response.json));
    },
    Effect.timeout(READ_TIMEOUT),
    Effect.catch((cause) =>
      Effect.logDebug("Atalaya did not answer", { cause }).pipe(Effect.as(null)),
    ),
  );

  const order = Effect.fn("Atalaya.order")(
    function* (input: AtalayaOrderInput) {
      // The token changes whenever Atalaya restarts, so each order reads the current one.
      const page = yield* (yield* send(HttpClientRequest.get(`${ORIGIN}/`))).text;
      const token = /<meta name="atalaya-csrf" content="([^"]+)"/.exec(page)?.[1];
      if (token === undefined) return yield* new AtalayaOrderError({ reason: null });
      const response = yield* send(
        HttpClientRequest.post(`${ORIGIN}/api/verda/ordenes`).pipe(
          HttpClientRequest.setHeaders({
            Origin: ORIGIN,
            "X-Portal": "1",
            "X-Atalaya-CSRF": token,
          }),
          HttpClientRequest.bodyJsonUnsafe(orderBody(input)),
        ),
      );
      const body = yield* response.json;
      if (response.status !== 202) {
        const { mensaje } = yield* decodeRefusal(body);
        return yield* new AtalayaOrderError({ reason: mensaje });
      }
      const { orden } = yield* decodeOrderReply(body);
      return { orderId: orden.id };
    },
    Effect.timeout(ORDER_TIMEOUT),
    Effect.mapError((cause) =>
      cause._tag === "AtalayaOrderError" ? cause : new AtalayaOrderError({ reason: null, cause }),
    ),
  );

  return Atalaya.of({ read: read(), order });
});

export const layer = Layer.effect(Atalaya, make);
