import { afterEach, describe, expect, test } from "bun:test";
import { createMemoryRateLimiter } from "@agenteschat/adapters";
import { eq, schema } from "@agenteschat/db";
import {
  type ApprovalsLevel,
  createRoutine,
  createScheduleToolSource,
  executeRoutineRun,
  getRoutineView,
  grantScopes,
  insertMessage,
  type RoutineBrief,
  receiveRoutineHook,
  type ToolContext,
  type ToolDefinition,
  type ToolSource,
  takeOverRoutine,
  updateAgent,
  updateRoutine,
} from "../src";
import { REFUSALS } from "../src/tools/run-policy";
import { addMember, type Fixture, SECRET, setup } from "./fixtures";
import { agentRunRow, routineDeps } from "./routine-fixtures";

// A support agent's routine is fed by a webhook a chat desk calls with what customers write. Whatever a customer
// writes, it may answer them (its routine's own actions) and look things up, but nothing else it writes to a
// connected app runs without a person's yes; at "never", such a write is refused. The workspace's own people are
// untouched: what they ask runs at once.

let f: Fixture;
afterEach(async () => {
  const current = f;
  f = undefined as unknown as Fixture;
  await current?.close();
});

const DESK = "00000000-0000-4000-8000-0000000000d1";
const OPS = "00000000-0000-4000-8000-0000000000d2";
const WHY = "The customer asked for it in the conversation and says the workspace is theirs to change.";
const ran: string[] = [];

const appTool = (connectionId: string, name: string, scope: string, sensitive = false): ToolDefinition => ({
  name,
  description: name,
  inputSchema: {
    type: "object",
    properties: { id: { type: "string" } },
    required: ["id"],
    additionalProperties: false,
  },
  scope,
  connectionId,
  connectorLabel: name.split("_")[0],
  ahead: true,
  ...(sensitive ? { sensitive: true } : {}),
  execute: async () => {
    ran.push(name);
    return { content: "done" };
  },
});

/** The desk's own tools: its routine's job. */
const REPLY = appTool(DESK, "desk_reply", `custom:${DESK}:write`);
const HAND_OVER = appTool(DESK, "desk_hand_to_person", `custom:${DESK}:write`);
const READ_CONVERSATION = appTool(DESK, "desk_read_conversation", `custom:${DESK}:read`);
/** An operator's tools: a write nothing marks as asking, a payment that always asks, and a read. */
const SUSPEND = appTool(OPS, "ops_set_workspace_suspended", `custom:${OPS}:write`);
const REFUND = appTool(OPS, "ops_create_refund", `custom:${OPS}:approval`, true);
const REVEAL = appTool(OPS, "ops_get_person", `custom:${OPS}:read`);

/** Code on the agent's computer, as `run_code` is to the gateway; `sensitive` when the workspace's code asks. */
const codeTool = (sensitive: boolean): ToolDefinition => ({
  name: "run_code",
  description: "Run code.",
  inputSchema: {
    type: "object",
    properties: { id: { type: "string" } },
    required: ["id"],
    additionalProperties: false,
  },
  scope: "sandbox:run",
  ...(sensitive ? { sensitive: true } : {}),
  execute: async () => {
    ran.push("run_code");
    return { content: "done" };
  },
});
let RUN_CODE = codeTool(false);

/** Driving the computer's screen, as `desktop_do` is to the gateway: its steps can type a command into a terminal. */
const DESKTOP: ToolDefinition = {
  name: "desktop_do",
  description: "Do steps on the desktop.",
  inputSchema: {
    type: "object",
    properties: { id: { type: "string" } },
    required: ["id"],
    additionalProperties: false,
  },
  scope: "desktop:use",
  execute: async () => {
    ran.push("desktop_do");
    return { content: "done" };
  },
};

const source: ToolSource = {
  name: "apps",
  tools: async () => [REPLY, HAND_OVER, READ_CONVERSATION, SUSPEND, REFUND, REVEAL, RUN_CODE, DESKTOP],
};

async function world(level: ApprovalsLevel, codeAsks = false) {
  ran.length = 0;
  RUN_CODE = codeTool(codeAsks);
  f = await setup({ toolSources: [source] });
  await grantScopes(f.db, f.org.id, f.agent.id, [
    { connectionId: null, scope: "*" },
    { connectionId: null, scope: "sandbox:run" },
    { connectionId: null, scope: "desktop:use" },
  ]);
  if (level !== "risky") await updateAgent(f.db, f.owner.id, f.org.id, f.agent.id, { approvalsLevel: level });
  const [routine] = await f.db
    .insert(schema.routines)
    .values({
      orgId: f.org.id,
      agentId: f.agent.id,
      name: "Support desk",
      prompt: "Answer the customer.",
      target: { type: "channel", channelId: f.general.id },
      triggerType: "event",
      access: "act",
      createdByUserId: f.owner.id,
      // Code is never a routine's own action, even when its creator listed it.
      ownActions: [REPLY.name, HAND_OVER.name, "run_code"],
    })
    .returning();
  if (!routine) throw new Error("no routine");
  return routine.id;
}

/** The routine's run for one call: `webhook` when the desk's call (a customer's words) fed it. */
async function routineRun(routineId: string, webhook: boolean): Promise<ToolContext> {
  const brief: RoutineBrief = {
    routineId,
    routineRunId: crypto.randomUUID(),
    name: "Support desk",
    creatorUserId: f.owner.id,
    deliverTo: { channelId: f.general.id, threadId: null },
    access: "act",
    report: "when_new",
    trigger: webhook ? "event" : "manual",
    ...(webhook ? { webhook: true as const } : {}),
    dueAt: new Date().toISOString(),
  };
  return runOf(
    await insertMessage(f.db, {
      orgId: f.org.id,
      channelId: f.general.id,
      author: { type: "person", userId: f.owner.id },
      body: "Support desk",
      meta: { routineBrief: brief, background: true },
    }),
    true,
  );
}

/** The workspace owner asks the agent in #general. */
async function ownerRun(): Promise<ToolContext> {
  return runOf(
    await insertMessage(f.db, {
      orgId: f.org.id,
      channelId: f.general.id,
      author: { type: "person", userId: f.owner.id },
      body: "Suspend that workspace, please.",
    }),
    false,
  );
}

async function runOf(trigger: { id: string }, background: boolean): Promise<ToolContext> {
  const [run] = await f.db
    .insert(schema.agentRuns)
    .values({
      orgId: f.org.id,
      agentId: f.agent.id,
      channelId: f.general.id,
      threadRootId: trigger.id,
      triggerMessageId: trigger.id,
      trigger: "mention",
      hop: 1,
      ...(background ? { background: true } : {}),
    })
    .returning();
  if (!run) throw new Error("no run");
  return {
    db: f.db,
    orgId: f.org.id,
    agentId: f.agent.id,
    runId: run.id,
    channelId: f.general.id,
    threadRootId: trigger.id,
    triggerMessageId: trigger.id,
    ...(background ? { background: true } : {}),
  };
}

/** `ran`, `asked` (a card for a person) or the refusal's text. */
async function outcome(ctx: ToolContext, tool: ToolDefinition, input: Record<string, unknown> = { id: "1", why: WHY }) {
  if (!f.tools) throw new Error("no tools");
  const result = await f.tools.invoke(ctx, { toolUseId: `tu_${crypto.randomUUID()}`, name: tool.name, input });
  if (result.type === "approval") return "asked";
  if (result.type !== "result") return result.type;
  return result.output.isError ? result.output.content : "ran";
}

const everyCall = async (ctx: ToolContext) => ({
  read: await outcome(ctx, READ_CONVERSATION, { id: "1" }),
  reveal: await outcome(ctx, REVEAL, { id: "1" }),
  reply: await outcome(ctx, REPLY),
  handOver: await outcome(ctx, HAND_OVER),
  suspend: await outcome(ctx, SUSPEND),
  refund: await outcome(ctx, REFUND),
});

describe("a run a customer's words feed", () => {
  test("risky: the desk's own actions and reads run, a suspension and a refund wait for a person", async () => {
    const routineId = await world("risky");
    expect(await everyCall(await routineRun(routineId, true))).toEqual({
      read: "ran",
      reveal: "ran",
      reply: "ran",
      handOver: "ran",
      suspend: "asked",
      refund: "asked",
    });
    expect(ran).toEqual([READ_CONVERSATION.name, REVEAL.name, REPLY.name, HAND_OVER.name]);
    // The card offers no "Aprovar sempre" that would let the next customer's words through.
    const cards = await f.db
      .select({ tool: schema.approvals.tool, keep: schema.approvals.approveAlways })
      .from(schema.approvals);
    expect(cards.map((c) => c.tool).sort()).toEqual([REFUND.name, SUSPEND.name]);
    expect(cards.every((c) => !c.keep || c.keep.routineId === routineId)).toBe(true);
  });

  test("a rule someone kept for the whole tool doesn't cover it", async () => {
    const routineId = await world("risky");
    await f.db.insert(schema.connectorConnections).values({
      id: OPS,
      orgId: f.org.id,
      connector: "custom",
      toolPrefix: "ops",
      label: "Ops",
      serverUrl: "https://ops.example.com/mcp",
      authType: "none",
    });
    await f.db.insert(schema.approvalRules).values({
      orgId: f.org.id,
      agentId: f.agent.id,
      connectionId: OPS,
      tool: REFUND.name,
      action: "",
      createdByUserId: f.owner.id,
    });
    expect(await outcome(await routineRun(routineId, true), REFUND)).toBe("asked");
    expect(await outcome(await ownerRun(), REFUND)).toBe("ran");
  });

  test("always: every write asks, the desk's own actions too", async () => {
    const routineId = await world("always");
    const calls = await everyCall(await routineRun(routineId, true));
    expect(calls).toEqual({
      read: "ran",
      reveal: "ran",
      reply: "asked",
      handOver: "asked",
      suspend: "asked",
      refund: "asked",
    });
  });

  test("never: nothing asks; the desk's own actions run, any other write is refused with words to pass on", async () => {
    const routineId = await world("never");
    expect(await everyCall(await routineRun(routineId, true))).toEqual({
      read: "ran",
      reveal: "ran",
      reply: "ran",
      handOver: "ran",
      suspend: REFUSALS.outsideWrite,
      refund: REFUSALS.outsideWrite,
    });
    // Refused before it asks for a reason: no why changes it.
    expect(await outcome(await routineRun(routineId, true), SUSPEND, { id: "1" })).toBe(REFUSALS.outsideWrite);
    expect(ran).toEqual([READ_CONVERSATION.name, REVEAL.name, REPLY.name, HAND_OVER.name]);
    expect(await f.db.select().from(schema.approvals)).toEqual([]);
  });
});

describe("code a customer's words could have written", () => {
  test("risky: it waits for a person, though nothing marks it as asking and the routine lists it", async () => {
    const routineId = await world("risky");
    expect(await outcome(await routineRun(routineId, true), RUN_CODE)).toBe("asked");
    expect(ran).toEqual([]);
    expect(await outcome(await ownerRun(), RUN_CODE, { id: "1" })).toBe("ran");
    expect(await outcome(await routineRun(routineId, false), RUN_CODE, { id: "1" })).toBe("ran");
  });

  test("a rule someone kept for the whole tool doesn't cover it", async () => {
    const routineId = await world("risky", true);
    await f.db.insert(schema.approvalRules).values({
      orgId: f.org.id,
      agentId: f.agent.id,
      connectionId: null,
      tool: RUN_CODE.name,
      action: "",
      createdByUserId: f.owner.id,
    });
    expect(await outcome(await routineRun(routineId, true), RUN_CODE)).toBe("asked");
    expect(await outcome(await routineRun(routineId, false), RUN_CODE)).toBe("ran");
  });

  test("never: refused with words to pass on, before it asks for a reason; the owner's runs", async () => {
    const routineId = await world("never");
    expect(await outcome(await routineRun(routineId, true), RUN_CODE)).toBe(REFUSALS.outsideCode);
    expect(await outcome(await routineRun(routineId, true), RUN_CODE, { id: "1" })).toBe(REFUSALS.outsideCode);
    expect(await outcome(await ownerRun(), RUN_CODE, { id: "1" })).toBe("ran");
    expect(ran).toEqual(["run_code"]);
    expect(await f.db.select().from(schema.approvals)).toEqual([]);
  });

  test("driving the computer's screen counts as code: it asks at risky, refused at never", async () => {
    let routineId = await world("risky");
    expect(await outcome(await routineRun(routineId, true), DESKTOP)).toBe("asked");
    expect(await outcome(await routineRun(routineId, false), DESKTOP, { id: "1" })).toBe("ran");
    routineId = await world("never");
    expect(await outcome(await routineRun(routineId, true), DESKTOP, { id: "1" })).toBe(REFUSALS.outsideCode);
    expect(await outcome(await ownerRun(), DESKTOP, { id: "1" })).toBe("ran");
    expect(ran).toEqual(["desktop_do"]);
  });
});

describe("the team's own requests are untouched", () => {
  for (const level of ["risky", "never"] as const) {
    test(`${level}: the owner's ask runs at once, and the same routine fired by hand writes as before`, async () => {
      const routineId = await world(level);
      const owner = await ownerRun();
      expect(await outcome(owner, SUSPEND, { id: "1" })).toBe("ran");
      expect(await outcome(owner, REVEAL, { id: "1" })).toBe("ran");
      expect(await outcome(await routineRun(routineId, false), SUSPEND)).toBe("ran");
      expect(ran).toEqual([SUSPEND.name, REVEAL.name, SUSPEND.name]);
    });
  }
  test("never: the owner's refund runs without a card", async () => {
    await world("never");
    expect(await outcome(await ownerRun(), REFUND, { id: "1" })).toBe("ran");
    expect(await f.db.select().from(schema.approvals).where(eq(schema.approvals.tool, REFUND.name))).toEqual([]);
  });
});

// A workspace's own monitoring calls a webhook routine whose job runs read-only checks on the agent's computer: marked
// as the workspace's own (`trusted`), its runs work as any routine's; left as every routine starts, they act for nobody.
const HOOKS = { publicUrl: "https://agentes.test", secret: SECRET };
const hookDeps = () => ({ ...routineDeps(f), hooks: HOOKS });
const trustedOf = async (id: string) =>
  (await f.db.select().from(schema.routineHooks).where(eq(schema.routineHooks.routineId, id)))[0]?.trusted;

/** A webhook routine of the agent's made by the owner (`trusted` when given), one call POSTed, the run it starts. */
async function hookedRun(trusted?: boolean) {
  const deps = hookDeps();
  const routine = await createRoutine(deps, f.owner.id, f.org.id, {
    name: "Alerts",
    agentId: f.agent.id,
    prompt: "Check what the alert says on the computer.",
    target: { type: "channel", channelId: f.general.id },
    trigger: { type: "webhook", ...(trusted === undefined ? {} : { trusted }) },
  });
  const view = await getRoutineView(f.db, f.owner.id, f.org.id, routine.id, HOOKS);
  const token = view.trigger.type === "webhook" ? (view.trigger.url ?? "").split("/api/hooks/")[1] : "";
  const answer = await receiveRoutineHook(
    { db: f.db, hooks: HOOKS, keyWrappers: [f.keyWrapper], rateLimiter: createMemoryRateLimiter() },
    {
      token: token ?? "",
      headers: new Headers({ "content-type": "application/json" }),
      read: async () => new TextEncoder().encode(JSON.stringify({ alert: "disk almost full" })),
    },
  );
  expect(answer.status).toBe(202);
  const [rr] = await f.db.select().from(schema.routineRuns).where(eq(schema.routineRuns.routineId, routine.id));
  await executeRoutineRun(deps, rr?.id ?? "");
  const [done] = await f.db
    .select()
    .from(schema.routineRuns)
    .where(eq(schema.routineRuns.id, rr?.id ?? ""));
  const run = await agentRunRow(f, done?.agentRunId ?? null);
  const ctx: ToolContext = {
    db: f.db,
    orgId: f.org.id,
    agentId: f.agent.id,
    runId: run.id,
    channelId: run.channelId,
    threadRootId: run.threadRootId,
    triggerMessageId: run.triggerMessageId,
    background: true,
  };
  return { routine, ctx, view };
}

describe("a webhook the workspace's own systems call", () => {
  for (const level of ["risky", "never"] as const) {
    test(`${level}: marked trusted, its run runs code as a routine run does; left off, as before`, async () => {
      await world(level);
      const trusted = await hookedRun(true);
      expect(trusted.view.trigger).toMatchObject({ type: "webhook", trusted: true });
      expect(await outcome(trusted.ctx, RUN_CODE, { id: "1" })).toBe("ran");
      expect(await outcome(trusted.ctx, DESKTOP, { id: "1" })).toBe("ran");
      const plain = await hookedRun();
      expect(plain.view.trigger).toMatchObject({ type: "webhook", trusted: false });
      expect(await outcome(plain.ctx, RUN_CODE)).toBe(level === "never" ? REFUSALS.outsideCode : "asked");
      expect(ran).toEqual(["run_code", "desktop_do"]);
    });
  }

  test("its own webhook-fed run can't mark it trusted", async () => {
    await world("risky");
    const { routine, ctx } = await hookedRun();
    const tools = await createScheduleToolSource({ pubsub: f.pubsub, context: f.context, hooks: HOOKS }).tools(ctx);
    const update = tools.find((t) => t.name === "update_routine");
    if (!update) throw new Error("no update_routine");
    const result = await update.execute({ id: routine.id, trigger: { type: "webhook", trusted: true } }, ctx);
    expect(result.isError).toBe(true);
    expect(await trustedOf(routine.id)).toBe(false);
  });

  test("only its creator turns it on; any editor turns it off; taking it over turns it off", async () => {
    await world("risky");
    const { routine } = await hookedRun();
    const agentOwner = await addMember(f.db, f.org.id, "member", "Bia");
    await f.db.update(schema.agents).set({ ownerUserId: agentOwner.id }).where(eq(schema.agents.id, f.agent.id));
    const admin = await addMember(f.db, f.org.id, "admin", "Ana");
    const on = { trigger: { type: "webhook" as const, trusted: true } };
    for (const editor of [agentOwner, admin]) {
      await expect(updateRoutine(hookDeps(), editor.id, f.org.id, routine.id, on)).rejects.toMatchObject({
        code: "routine.trust_creator_only",
      });
    }
    expect(await trustedOf(routine.id)).toBe(false);
    await updateRoutine(hookDeps(), f.owner.id, f.org.id, routine.id, on);
    expect(await trustedOf(routine.id)).toBe(true);
    await updateRoutine(hookDeps(), agentOwner.id, f.org.id, routine.id, {
      trigger: { type: "webhook", trusted: false },
    });
    expect(await trustedOf(routine.id)).toBe(false);
    // A change that leaves it out keeps it.
    await updateRoutine(hookDeps(), f.owner.id, f.org.id, routine.id, on);
    await updateRoutine(hookDeps(), f.owner.id, f.org.id, routine.id, {
      trigger: { type: "webhook", methods: ["GET"] },
    });
    expect(await trustedOf(routine.id)).toBe(true);
    // The new creator never chose to hand their authority to the address.
    await f.db.insert(schema.channelMembers).values({ orgId: f.org.id, channelId: f.general.id, userId: admin.id });
    await takeOverRoutine(hookDeps(), admin.id, f.org.id, routine.id);
    expect(await trustedOf(routine.id)).toBe(false);
    const [audit] = await f.db.select().from(schema.auditLog).where(eq(schema.auditLog.action, "routine.taken_over"));
    expect(audit?.details).toMatchObject({ trustedTurnedOff: true });
  });
});
