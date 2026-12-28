import { spawn, type ChildProcessByStdio } from "node:child_process";
import { randomUUID } from "node:crypto";
import { Readable, Writable } from "node:stream";
import * as acp from "@agentclientprotocol/sdk";
import type { AiModelInfo, AiOptionValue, AiToolCall, AiToolKind } from "shared/domain/ai/chat.js";
import {
  type AgentPicture, AgentError, type AgentLearned, type AgentSession, type AgentSessionRequest, type AgentSettings, type AgentTurnEnd, type AgentUpdate,
} from "../agentRuntime.js";
import { findModeOption, toAgentUpdate, toApproval, toCommands, toModelInfo, toSettings } from "./translate.js";

export interface AgentProgram {
  /** Absolute. */
  path: string;
  args: readonly string[];
  /** All of it: nothing is added. */
  env: Record<string, string>;
  /** The mode every session is put in, when the agent offers it. */
  mode: string;
  /** The mode in which it asks before it changes anything. */
  askMode: string;
}

export interface AgentTimings {
  /** How long starting the program, and opening or resuming a session, may take. */
  startMs: number;
  /** How long a cancelled turn may go on before the program is ended. */
  stopMs: number;
  /** How long the program stays without a turn. */
  idleMs: number;
}

interface Turn {
  onUpdate: (update: AgentUpdate) => void;
  /** Ends the turn although the agent goes on. */
  giveUp: () => void;
  questions: Map<string, { choiceIds: ReadonlySet<string>; answer: (response: acp.RequestPermissionResponse) => void }>;
  isCancelled: boolean;
  isReadOnly: boolean;
  /** Each call told so far: a question can leave its kind out, and an agent how it ended. */
  calls: Map<string, { kind?: AiToolKind; state: AiToolCall["state"] }>;
  /** The program need not stay for this turn any more. */
  rest: () => void;
}

interface OpenSession {
  folder: string;
  /** What the agent does not take as a system prompt goes in front of the first message. */
  untold: readonly string[];
  turn: Turn | null;
  /** As the agent told them last. */
  options: readonly acp.SessionConfigOption[];
  /** Those it offers beside its options, for an agent that has no option for the mode. */
  modes: ReadonlySet<string>;
  /** Settles once the agent works on none of its turns, also not on one that was given up. */
  quiet: Promise<unknown>;
}

const KILL_AFTER_MS = 2000;
const MAX_ERROR_LINES = 12;
const MAX_ERROR_LENGTH = 1500;
const DISCOVER_LINGER_MS = 300;
const WITHDRAWN: acp.RequestPermissionResponse = { outcome: { outcome: "cancelled" } };
const CHANGING: ReadonlySet<AiToolKind> = new Set(["edit", "delete", "move"]);
const NO_ASKING_MODE = "It has no mode in which it asks before it acts, so this message was not sent as read-only.";

const wait = (ms: number) => new Promise<void>(resolve => { setTimeout(resolve, ms).unref(); });

/** One run of an agent's program, with all sessions open in it. Once it has ended it stays so. */
export class AcpProcess {
  private readonly child: ChildProcessByStdio<Writable, Readable, Readable>;
  private readonly connection: acp.ClientConnection;
  private readonly sessions = new Map<string, OpenSession>();
  /** Rejects when the program ends, whatever the reason. */
  private readonly end: Promise<never>;
  private readonly ready: Promise<acp.InitializeResponse>;
  private written = "";
  private idle: NodeJS.Timeout | undefined;
  private busy = 0;
  private isRetired = false;
  hasEnded = false;

  constructor(
    private readonly program: AgentProgram, private readonly timings: AgentTimings, onEnd: () => void,
    private readonly learn: (learned: AgentLearned) => void,
  ) {
    this.child = spawn(program.path, program.args, { cwd: program.env.HOME ?? "/", env: program.env, stdio: ["pipe", "pipe", "pipe"] });
    this.child.stderr.setEncoding("utf8").on("data", (text: string) => { this.written = (this.written + text).slice(-8 * MAX_ERROR_LENGTH); });
    // A write to a program that has just ended. Its end is told by `end`.
    this.child.stdin.on("error", () => {});
    this.end = new Promise((_, reject) => {
      const ended = (error: AgentError) => {
        if (this.hasEnded) return;
        this.hasEnded = true;
        clearTimeout(this.idle);
        reject(error);
        this.connection.close();
        onEnd();
      };
      this.child.once("error", error => ended(new AgentError("missing", error.message)));
      // Its last words can arrive after its end, unless a program it started keeps the pipe open.
      this.child.once("exit", (code, signal) => {
        void Promise.race([new Promise(resolve => this.child.once("close", resolve)), wait(200)])
          .then(() => ended(new AgentError("crashed", `It ended with ${signal ?? `code ${code}`}`, this.lastWords())));
      });
    });
    this.end.catch(() => {});
    this.connection = acp.client({ name: "ttrpg-session-manager" })
      .onNotification("session/update", ({ params }) => { this.hear(params); })
      .onRequest("session/request_permission", ({ params }) => this.ask(params))
      .connect(acp.ndJsonStream(Writable.toWeb(this.child.stdin), Readable.toWeb(this.child.stdout) as ReadableStream<Uint8Array>));
    this.ready = this.request("initialize", {
      protocolVersion: acp.PROTOCOL_VERSION,
      // The agent reads, writes and runs by itself, as the owner's account.
      clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false, session: { configOptions: { boolean: {} } } },
      clientInfo: { name: "ttrpg-session-manager", version: "1" },
    }, timings.startMs);
    this.ready.then(
      ({ agentCapabilities }) => { this.learn({ takesPictures: agentCapabilities?.promptCapabilities?.image === true }); },
      () => { void this.kill(); },
    );
  }

  private lastWords(): string | undefined {
    return this.written.trim().split("\n").slice(-MAX_ERROR_LINES).join("\n").slice(-MAX_ERROR_LENGTH) || undefined;
  }

  /**
   * Asks the agent. Fails with an `AgentError`, also when the program ends or, with a limit, stays silent.
   * The program stays until `rest` is called, which this does at the end.
   */
  private async request<Method extends acp.AgentRequestMethod>(
    method: Method, params: acp.AgentRequestParamsByMethod[Method], limitMs?: number, rest = this.stayAwake(),
  ): Promise<acp.AgentRequestResponsesByMethod[Method]> {
    let timer: NodeJS.Timeout | undefined;
    const silent = limitMs === undefined ? [] : [new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new AgentError("silent", "It did not answer", this.lastWords())), limitMs);
    })];
    try {
      return await Promise.race([this.connection.agent.request(method, params), this.end, ...silent]);
    } catch (error) {
      if (error instanceof AgentError) throw error;
      if (error instanceof acp.RequestError) {
        if (error.code === -32000) {
          // This program can stay with the sign-in it began with. The next one finds a new one.
          this.isRetired = true;
          throw new AgentError("signedOut", error.message);
        }
        if (error.code === -32002) throw new AgentError("sessionGone", error.message);
        throw new AgentError("refused", error.message, this.lastWords());
      }
      // The connection broke. Either the program has ended, or nothing can reach it any more.
      void this.kill();
      return await this.end;
    } finally {
      clearTimeout(timer);
      rest();
    }
  }

  /** Keeps the program until the answered function is called. Calling that again changes nothing. */
  private stayAwake(): () => void {
    this.busy += 1;
    clearTimeout(this.idle);
    let isResting = false;
    return () => {
      if (isResting) return;
      isResting = true;
      this.busy -= 1;
      if (this.busy > 0 || this.hasEnded) return;
      if (this.isRetired) void this.kill();
      else this.idle = setTimeout(() => void this.kill(), this.timings.idleMs).unref();
    };
  }

  hasOpen(sessionId: string): boolean {
    return this.sessions.has(sessionId);
  }

  async open(request: AgentSessionRequest, resumed?: string): Promise<AgentSession> {
    const { agentCapabilities } = await this.ready;
    const takesInstructions = Boolean(agentCapabilities?.sessionCapabilities?.systemPrompt);
    const params = {
      cwd: request.folder, mcpServers: [],
      ...(takesInstructions && request.instructions.length > 0 && {
        systemPrompt: { mode: "append" as const, content: request.instructions.map(text => ({ type: "text" as const, text })) },
      }),
    };
    const [id, answer] = resumed === undefined
      ? await this.request("session/new", params, this.timings.startMs).then(created => [created.sessionId, created] as const)
      : [resumed, await this.request("session/resume", { ...params, sessionId: resumed }, this.timings.startMs)];
    const options = answer.configOptions ?? [];
    this.sessions.set(id, {
      folder: request.folder, untold: takesInstructions || resumed !== undefined ? [] : request.instructions, turn: null, options, quiet: Promise.resolve(),
      modes: new Set(answer.modes?.availableModes.map(offered => offered.id)),
    });
    this.learnOptions(options);

    // A resumed session can come back with the agent's defaults, so the mode is set every time.
    const model = await this.setMode(id, false) ?? toModelInfo(options);
    return { id, model };
  }

  /** The model as the agent tells it afterwards, or null when it told none. */
  async setMode(sessionId: string, isReadOnly: boolean): Promise<AiModelInfo | null> {
    const session = this.sessions.get(sessionId);
    if (!session) throw new AgentError("sessionGone", "The session is not open");
    const mode = isReadOnly ? this.program.askMode : this.program.mode;
    const option = findModeOption(session.options, mode);
    try {
      if (option) return await this.setOption(sessionId, option, mode);
      if (session.modes.has(mode)) await this.request("session/set_mode", { sessionId, modeId: mode }, this.timings.startMs);
      else if (isReadOnly) throw new AgentError("refused", NO_ASKING_MODE);
    } catch (error) {
      if (!(error instanceof AgentError && error.failure === "refused")) throw error;
      // An agent that keeps its own mode asks before it acts, and the chat can answer that.
      if (isReadOnly) throw new AgentError("refused", NO_ASKING_MODE);
    }
    return null;
  }

  async setOption(sessionId: string, configId: string, value: AiOptionValue): Promise<AiModelInfo | null> {
    const params = typeof value === "boolean" ? { sessionId, configId, type: "boolean" as const, value } : { sessionId, configId, value };
    const { configOptions } = await this.request("session/set_config_option", params, this.timings.startMs);
    this.keep(sessionId, configOptions);
    return toModelInfo(configOptions);
  }

  private keep(sessionId: string, options: readonly acp.SessionConfigOption[]): void {
    const session = this.sessions.get(sessionId);
    if (session) session.options = options;
    this.learnOptions(options);
  }

  private learnOptions(configOptions: readonly acp.SessionConfigOption[]): void {
    const { models, modelId, options } = toSettings(configOptions);
    if (modelId !== null) this.learn({ models, options: { modelId, options } });
  }

  settings(sessionId: string): AgentSettings | null {
    const session = this.sessions.get(sessionId);
    return session ? toSettings(session.options) : null;
  }

  /** Walks a session of its own through the models, to learn the options of each. */
  async discover(request: AgentSessionRequest): Promise<void> {
    const { id } = await this.open(request);
    try {
      const { modelOptionId, modelId: first, models } = this.settings(id)!;
      for (const model of models) {
        if (!modelOptionId || model.id === first) continue;
        try {
          await this.setOption(id, modelOptionId, model.id);
        } catch (error) {
          // One that cannot be chosen has no options to learn.
          if (!(error instanceof AgentError && error.failure === "refused")) throw error;
        }
      }
      // Commands are told after the session, in their own time.
      await wait(DISCOVER_LINGER_MS);
    } finally {
      this.sessions.delete(id);
    }
  }

  async prompt(
    sessionId: string, texts: readonly string[], onUpdate: Turn["onUpdate"], pictures: readonly AgentPicture[] = [], isReadOnly = false,
  ): Promise<AgentTurnEnd> {
    const session = this.sessions.get(sessionId);
    if (!session) throw new AgentError("sessionGone", "The session is not open");
    if (session.turn) throw new AgentError("refused", "The session is answering already");
    let giveUp = () => {};
    const givenUp = new Promise<"stopped">(resolve => { giveUp = () => resolve("stopped"); });
    const turn: Turn = { onUpdate, giveUp, questions: new Map(), isCancelled: false, isReadOnly, calls: new Map(), rest: this.stayAwake() };
    session.turn = turn;
    // A command is run only when it stands first.
    const inOrder = texts[0]?.startsWith("/") ? [...texts, ...session.untold] : [...session.untold, ...texts];
    const prompt = [
      ...inOrder.map(text => ({ type: "text" as const, text })),
      ...pictures.map(picture => ({ type: "image" as const, ...picture })),
    ];
    session.untold = [];
    try {
      const answered = this.request("session/prompt", { sessionId, prompt }, undefined, turn.rest);
      session.quiet = answered.catch(() => {});
      const end = await Promise.race([answered.then(({ stopReason }) => stopReason), givenUp]);
      switch (end) {
        case "end_turn": return "done";
        case "stopped": return "stopped";
        // Codex ends its turn so when an edit or a command was refused; nobody stopped it.
        case "cancelled": {
          if (turn.isCancelled) return "stopped";
          for (const [id, { state }] of turn.calls) if (state === "waiting" || state === "running") this.tell(turn, { type: "tool", call: { id, state: "failed" } });
          return "quit";
        }
        case "refusal": return "declined";
        default: return "limit";
      }
    } catch (error) {
      // Some agents fail a turn that was cancelled.
      if (turn.isCancelled) return "stopped";
      if (error instanceof AgentError && error.failure === "sessionGone") this.sessions.delete(sessionId);
      throw error;
    } finally {
      session.turn = null;
      this.withdraw(turn);
    }
  }

  cancel(sessionId: string): void {
    const turn = this.sessions.get(sessionId)?.turn;
    if (!turn || turn.isCancelled) return;
    turn.isCancelled = true;
    this.withdraw(turn);
    this.connection.agent.notify("session/cancel", { sessionId }).catch(() => {});
    void wait(this.timings.stopMs).then(async () => {
      if (this.sessions.get(sessionId)?.turn !== turn) return;
      // It takes no more sessions, and stays only for the turns of others. This one's request can still be answered.
      this.isRetired = true;
      turn.rest();
      // Alone, it is ended before the turn counts as over: until then it may still write.
      if (this.busy <= 0) await this.kill();
    }).then(() => { turn.giveUp(); });
  }

  async whenQuiet(sessionId: string): Promise<void> {
    await this.sessions.get(sessionId)?.quiet;
  }

  answer(sessionId: string, approvalId: string, choiceId: string): boolean {
    const questions = this.sessions.get(sessionId)?.turn?.questions;
    const question = questions?.get(approvalId);
    if (!question?.choiceIds.has(choiceId)) return false;
    questions!.delete(approvalId);
    question.answer({ outcome: { outcome: "selected", optionId: choiceId } });
    return true;
  }

  get isOpen(): boolean {
    return !this.hasEnded && !this.isRetired;
  }

  private withdraw(turn: Turn): void {
    for (const { answer } of turn.questions.values()) answer(WITHDRAWN);
    turn.questions.clear();
  }

  private hear({ sessionId, update }: acp.SessionNotification): void {
    // Told at any time, also before the session is known here.
    if (update.sessionUpdate === "available_commands_update") { this.learn({ commands: toCommands(update.availableCommands) }); return; }
    if (update.sessionUpdate === "config_option_update") this.keep(sessionId, update.configOptions);
    const session = this.sessions.get(sessionId);
    const told = session?.turn && toAgentUpdate(update, session.folder);
    if (!told) return;
    this.tell(session!.turn!, told);
  }

  private tell(turn: Turn, update: AgentUpdate): void {
    if (update.type === "tool") {
      const { id, kind, state } = update.call;
      const known = turn.calls.get(id);
      turn.calls.set(id, { kind: kind ?? known?.kind, state: state ?? known?.state ?? "waiting" });
    }
    turn.onUpdate(update);
  }

  private ask(request: acp.RequestPermissionRequest): Promise<acp.RequestPermissionResponse> | acp.RequestPermissionResponse {
    const session = this.sessions.get(request.sessionId);
    const turn = session?.turn;
    if (!turn || turn.isCancelled) return WITHDRAWN;
    const { approval, call } = toApproval(randomUUID(), request, session.folder);
    const kind = request.toolCall.kind ? approval.kind : turn.calls.get(request.toolCall.toolCallId)?.kind ?? approval.kind;
    // Asked of what came and not of the approval, which leaves out a diff that is too long to show.
    const showsChange = request.toolCall.content?.some(({ type }) => type === "diff") ?? false;
    if (turn.isReadOnly && (CHANGING.has(kind) || showsChange)) {
      this.tell(turn, { ...call, call: { ...call.call, state: "failed" } });
      const no = request.options.find(option => option.kind === "reject_once") ?? request.options.find(option => option.kind === "reject_always");
      return no ? { outcome: { outcome: "selected", optionId: no.optionId } } : WITHDRAWN;
    }
    // A rule that allows from now on would outlast the message.
    if (turn.isReadOnly) approval.choices = approval.choices.filter(choice => choice.kind !== "always");
    const answered = new Promise<acp.RequestPermissionResponse>(resolve => {
      turn.questions.set(approval.id, { choiceIds: new Set(approval.choices.map(({ id }) => id)), answer: resolve });
    });
    this.tell(turn, call);
    this.tell(turn, { type: "asks", approval });
    return answered;
  }

  /** For a server that ends before the program did. */
  killNow(): void {
    this.child.kill("SIGKILL");
  }

  /** Ends the program: its input closes, then it is told to, then it is made to. */
  async kill(): Promise<void> {
    if (this.hasEnded) return;
    this.isRetired = true;
    this.child.stdin.end();
    this.child.kill("SIGTERM");
    const force = setTimeout(() => this.child.kill("SIGKILL"), KILL_AFTER_MS);
    await this.end.catch(() => {});
    clearTimeout(force);
  }
}
