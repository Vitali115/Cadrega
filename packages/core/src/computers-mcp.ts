import { COMPUTERS_SERVER, COMPUTERS_TOOL_INPUTS } from "@cadrega/contracts";
import { serveMcpAuthority, toolDefinitions, type McpTool } from "./mcp-authority";
// The providers pre-approve these names (they cannot import from the core): the table below must declare each one.
import type { ComputersTool } from "../../providers/src/computers-tools";

/**
 * Delivery 4, the agent's side of WORK ENTRUSTED TO ANOTHER COMPUTER: the cadrega_computers MCP
 * tools, served as cadrega_orchestra is (orchestra-mcp.ts). The calls are answered by the engine's
 * runner (`computersTool`, over delegations.ts); this file gives the tools' words and the server.
 * The inputs are the contracts' (`COMPUTERS_TOOL_INPUTS`), with a description on each field.
 */

/** What a session with the tools reads once (as `orchestraInstruction`). */
export const COMPUTERS_INSTRUCTION = `You can entrust work to another Computer of the person's, paired with this one through Connect, with the cadrega_computers MCP tools: computers_list says which Computers can be asked, whether each is reachable now and accepts work, and what it offers; job_start entrusts a job to one; job_list, job_send and job_stop follow, steer and stop the jobs of this chat. A job is an ordinary chat on that Computer, run on that Computer's accounts and under its own limits, outside this Mac's Orchestra budgets; it knows only the task you give it. Its report reaches you by itself, once, as a message that begins [Lavoro affidato a «…»: …], while you work or as a new turn. So after entrusting a job, do what you can do yourself and end your turn: do not poll and do not sleep. job_wait is only for a short wait when your very next step needs a result. The other Computer may be unreachable: a start or a message is then refused at once, and the tools say so and since when. A question the job asks is answered by the person there: until they do, its state is waitingForPerson. Entrust work when the person asks for it, or when the work needs that Computer.`;

const inputs = COMPUTERS_TOOL_INPUTS;
const job = "The job's id, as job_start and job_list give it";

const TOOLS = {
  computers_list: {
    description:
      "Lists the Computers paired with this one that a job can be entrusted to: for each, its name and key, whether it is reachable now and since when, whether it accepts work from other Computers (when it does not, where the person turns it on there), the providers, models and efforts it offers with its default, and its projects by folder. old: an older Cadrega there, with no jobs at all.",
    input: inputs.computers_list,
    annotations: {
      title: "The Computers work can be entrusted to",
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
  },
  job_start: {
    description:
      "Entrusts a job to another Computer and returns at once with the job's id and state. The job is an ordinary chat on that Computer, run on that Computer's accounts and under its own limits, outside this Mac's Orchestra budgets. A Computer that is not reachable now is refused at once, and nothing is kept for later; so is a provider, model, effort or project it does not offer, with what it offers. Its report reaches you by itself, once, as a message that begins [Lavoro affidato a «<Computer>»: …]: do not poll; end your turn when you have nothing else to do. If the job asks the person something there, its state is waitingForPerson until the person answers on that Computer.",
    input: inputs.job_start.extend({
      computer: inputs.job_start.shape.computer.describe("The Computer, by its name as computers_list gives it (or its key)"),
      task: inputs.job_start.shape.task.describe(
        "The whole task, self-contained: the job knows only this, not this chat. Name the goal, the files, the constraints and what done means",
      ),
      title: inputs.job_start.shape.title.describe("What the person reads as the job's title"),
      provider: inputs.job_start.shape.provider.describe("A provider that Computer offers (computers_list). Omitted: that Computer's default"),
      model: inputs.job_start.shape.model.describe("A model of that provider, as computers_list names it. Omitted: that provider's default there"),
      effort: inputs.job_start.shape.effort.describe("One of the efforts computers_list lists for that model"),
      project: inputs.job_start.shape.project.describe(
        "A project of that Computer, by its folder as computers_list gives it. Omitted: its default folder for work from another Computer",
      ),
    }),
    annotations: {
      title: "Entrust a job to another Computer",
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: false,
    },
  },
  job_list: {
    description:
      "Lists the jobs this chat entrusted to other Computers: each one's id, Computer, state (asked, accepted, working, waitingForPerson, done, failed, stopped) and since when, whether that Computer is reachable now (since when it is not) and when it was last heard from, what the job used there, any report_gap that prevents confirmation of an Orchestra result, the reports still on their way to you, and a stop asked and not yet confirmed.",
    input: inputs.job_list,
    annotations: {
      title: "The jobs this chat entrusted",
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
  },
  job_send: {
    description:
      "Writes to a job of this chat: more work, a correction, an answer, as a message in that job's chat on the other Computer. A job that is done, failed or stopped works again, and its next report reaches you the same way. Refused at once when that Computer is not reachable now; never given twice when its answer is lost.",
    input: inputs.job_send.extend({
      job: inputs.job_send.shape.job.describe(job),
      text: inputs.job_send.shape.text.describe("The message, self-contained"),
    }),
    annotations: {
      title: "Write to a job",
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: false,
    },
  },
  job_stop: {
    description:
      "Stops a job of this chat on the other Computer. When that Computer is not reachable now, the stop is kept and asked again when it is back: the result says whether it is confirmed. What the job did stays in its chat there; job_send can give it work again.",
    input: inputs.job_stop.extend({ job: inputs.job_stop.shape.job.describe(job) }),
    annotations: {
      title: "Stop a job",
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: true,
      openWorldHint: false,
    },
  },
  job_wait: {
    description:
      "Waits a short time, at most 120 seconds, for jobs of this chat to change state or report, and returns their states. Only when your very next step needs a result now: otherwise end your turn, the reports reach you by themselves. A report still comes as its message; a wait that runs out stops nothing.",
    input: inputs.job_wait.extend({
      jobs: inputs.job_wait.shape.jobs.describe("Jobs by id. Omitted: every job of this chat still open"),
      seconds: inputs.job_wait.shape.seconds.describe("How long to wait at most, up to 120; 30 by default"),
    }),
    annotations: {
      title: "Wait for jobs",
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
  },
} as const satisfies Record<ComputersTool, McpTool>;

export type ComputersToolName = keyof typeof TOOLS;
export const COMPUTERS_TOOL_NAMES = Object.keys(TOOLS) as ComputersToolName[];
export const COMPUTERS_TOOL_DEFINITIONS = toolDefinitions(TOOLS);

/** Who is calling: always the chat the token was issued to, never an argument. */
export interface ComputersOwner {
  conversationId: string;
}
export type ComputersToolRunner = (owner: ComputersOwner, name: string, args: Record<string, unknown>, signal: AbortSignal) => Promise<unknown>;

/** A call may hold its request for the longest job_wait, and some more. */
const WAIT_MS = 120_000;
const REQUEST_MS = WAIT_MS + 30_000;

export async function serveComputersMcp() {
  // The tools each chat has: none for a group, a job from afar, or a chat once Connect is off.
  let offer: ((owner: ComputersOwner) => readonly string[]) | undefined;
  const authority = await serveMcpAuthority<ComputersOwner>({
    name: COMPUTERS_SERVER,
    tools: TOOLS,
    offered: (owner) => offer?.(owner) ?? COMPUTERS_TOOL_NAMES,
    requestTimeoutMs: REQUEST_MS,
  });
  return {
    ...authority,
    /** Which tools a chat is offered, asked at each listing and call. */
    offer(tools: (owner: ComputersOwner) => readonly string[]) {
      offer = tools;
    },
    bind(run: ComputersToolRunner) {
      authority.bind((owner, name, args, signal) => run(owner, name, args as Record<string, unknown>, signal));
    },
  };
}
export type ComputersMcp = Awaited<ReturnType<typeof serveComputersMcp>>;
