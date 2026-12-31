import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as HttpClient from "effect/http/HttpClient";
import type * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";

import * as Atalaya from "./Atalaya.ts";

const box = (vcpus: number, ci: number, cpu: number | null, alto = false) => ({
  id: "box-id",
  vcpus,
  ci,
  lista: true,
  desde: 1_799_990_000_000,
  recursos: [
    { nombre: "CPU", pct: cpu, alto },
    { nombre: "Espera E/S", pct: 3, alto: false },
  ],
});
const verda = {
  cuentas: ["owner@example.com"],
  coste: { eurHora: 1, iva: 0.21 },
  local: {
    disponible: true,
    estado: "lista",
    trabajoEn: "nube",
    ci: { auto: true, fijo: null, cola: 3 },
    fin: 1_800_000_000_000,
    eurHora: 0.2,
    cajas: [
      box(32, 16, 40),
      box(8, 0, 91, true),
      {
        ...box(16, 0, null),
        lista: false,
        paso: { paso: 2, pasos: 5, clave: "docker", texto: "instalando Docker", lleva: "1 min" },
      },
    ],
    trabajos: [{ worktree: "wt-a", orden: "dy test a.test.ts", desde: 1_799_999_000_000 }],
  },
  ordenes: [
    { id: "other", nombre: "ci1", estado: "fallo", detalle: "not ours" },
    { id: "ours", nombre: "local", estado: "ejecutando", detalle: null },
  ],
};

const withAtalaya = (answer: (request: HttpClientRequest.HttpClientRequest) => Response) =>
  Atalaya.layer.pipe(
    Layer.provide(
      Layer.succeed(
        HttpClient.HttpClient,
        HttpClient.make((request) =>
          Effect.sync(() => HttpClientResponse.fromWeb(request, answer(request))),
        ),
      ),
    ),
  );

it.effect("sums the ready machines and leaves out accounts and other orders", () =>
  Effect.gen(function* () {
    const capacity = yield* (yield* Atalaya.Atalaya).read;
    assert.deepStrictEqual(capacity, {
      state: "ready",
      workOn: "cloud",
      totalVcpus: 40,
      machines: [
        { vcpus: 32, ciVcpus: 16, ready: true, setup: null },
        { vcpus: 8, ciVcpus: 0, ready: true, setup: null },
        {
          vcpus: 16,
          ciVcpus: 0,
          ready: false,
          setup: { step: 2, steps: 5, kind: "docker", startedAt: 1_799_990_000_000 },
        },
      ],
      ciVcpus: 16,
      split: "auto",
      ciQueue: 3,
      endsAt: 1_800_000_000_000,
      eurPerHour: 0.2 * 1.21,
      resources: [{ kind: "cpu", percent: 91, high: true }],
      jobs: [{ worktree: "wt-a", command: "dy test a.test.ts", startedAt: 1_799_999_000_000 }],
      order: { id: "ours", state: "pending", detail: null },
    });
  }).pipe(Effect.provide(withAtalaya(() => Response.json(verda)))),
);

it.effect("reads as absent when something else answers on the port", () =>
  Effect.gen(function* () {
    assert.isNull(yield* (yield* Atalaya.Atalaya).read);
  }).pipe(Effect.provide(withAtalaya(() => new Response("<html>", { status: 404 })))),
);

it.effect("orders with the page's token and reports Atalaya's reason for refusing", () => {
  const posts: Array<{ readonly headers: Record<string, string>; readonly body: unknown }> = [];
  const answer = (request: HttpClientRequest.HttpClientRequest) => {
    if (request.method === "GET")
      return new Response('<meta name="atalaya-csrf" content="token-1">');
    const body: unknown =
      request.body._tag === "Uint8Array"
        ? JSON.parse(new TextDecoder().decode(request.body.body))
        : null;
    posts.push({ headers: { ...request.headers }, body });
    return posts.length === 1
      ? Response.json({ ok: true, orden: { id: "order-1" } }, { status: 202 })
      : Response.json({ codigo: "local_plazo", mensaje: "too long" }, { status: 422 });
  };
  return Effect.gen(function* () {
    const atalaya = yield* Atalaya.Atalaya;
    assert.deepStrictEqual(yield* atalaya.order({ _tag: "Extend", endsAt: 1_800_000_000_000 }), {
      orderId: "order-1",
    });
    const refused = yield* Effect.flip(atalaya.order({ _tag: "Split", ciVcpus: 16 }));
    assert.strictEqual(refused.reason, "too long");
    assert.deepStrictEqual(
      posts.map(({ body }) => body),
      [
        { accion: "local-ampliar", hasta: 1_800_000_000_000 },
        { accion: "local-ci", vcpus: 16 },
      ],
    );
    assert.strictEqual(posts[0]!.headers["x-atalaya-csrf"], "token-1");
    assert.strictEqual(posts[0]!.headers.origin, "http://127.0.0.1:4700");
  }).pipe(Effect.provide(withAtalaya(answer)));
});
