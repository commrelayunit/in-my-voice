import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import type { ExtensionAPI, ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import { CONFIG_FILENAME, readConfig } from "../src/config.ts";
import inMyVoice from "../src/index.ts";

type Notification = { message: string; type: "info" | "warning" | "error" | undefined };
type RegisteredCommand = {
  description: string;
  getArgumentCompletions(prefix: string): Array<{ value: string; label: string }> | null;
  handler(args: string, ctx: ExtensionCommandContext): Promise<void>;
};
function createExtension(): { command: RegisteredCommand; requests: string[] } {
  let command: RegisteredCommand | undefined;
  const requests: string[] = [];
  const api = {
    registerCommand(name: string, registered: RegisteredCommand) {
      assert.equal(name, "imv");
      command = registered;
    },
    registerEntryRenderer() {},
    sendMessage(message: { content: string; display: boolean }, options: unknown) {
      assert.deepEqual(options, { triggerTurn: true, deliverAs: "followUp" });
      assert.equal(message.display, false);
      requests.push(message.content);
    },
  } as unknown as ExtensionAPI;

  inMyVoice(api);
  if (command === undefined) {
    throw new Error("In My Voice did not register /imv");
  }

  return { command, requests };
}

function createContext(options: {
  cwd: string;
  selectAnswers?: Array<string | undefined>;
  mode?: "tui" | "print";
}): { context: ExtensionCommandContext; notifications: Notification[]; selectedTitles: string[] } {
  const notifications: Notification[] = [];
  const selectedTitles: string[] = [];
  const selectAnswers = [...(options.selectAnswers ?? [])];
  const context = {
    mode: options.mode ?? "tui",
    cwd: options.cwd,
    ui: {
      notify(message: string, type?: Notification["type"]) {
        notifications.push({ message, type });
      },
      async select(title: string): Promise<string | undefined> {
        selectedTitles.push(title);
        return selectAnswers.shift();
      },
    },
  } as unknown as ExtensionCommandContext;

  return { context, notifications, selectedTitles };
}

test("registers /imv with command completions", () => {
  const { command } = createExtension();

  assert.equal(command.description, "Use In My Voice writing workflows");
  assert.deepEqual(command.getArgumentCompletions("d"), [{ value: "draft", label: "draft" }]);
  assert.deepEqual(command.getArgumentCompletions(""), [
    { value: "profile", label: "profile" },
    { value: "capture", label: "capture" },
    { value: "organize", label: "organize" },
    { value: "draft", label: "draft" },
    { value: "revise", label: "revise" },
  ]);
  assert.equal(command.getArgumentCompletions("profile "), null);
});

test("/imv profile selects a profile name without reading profile contents", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "imv-extension-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const previousAgentDir = process.env.PI_CODING_AGENT_DIR;
  const previousProfileDir = process.env.IN_MY_VOICE_PROFILE_DIR;
  process.env.PI_CODING_AGENT_DIR = join(directory, "agent");
  process.env.IN_MY_VOICE_PROFILE_DIR = join(directory, "profiles");
  t.after(() => {
    if (previousAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = previousAgentDir;
    if (previousProfileDir === undefined) delete process.env.IN_MY_VOICE_PROFILE_DIR;
    else process.env.IN_MY_VOICE_PROFILE_DIR = previousProfileDir;
  });

  await mkdir(process.env.IN_MY_VOICE_PROFILE_DIR);
  await writeFile(join(process.env.IN_MY_VOICE_PROFILE_DIR, "work.json"), "private profile contents", "utf8");

  const { command, requests } = createExtension();
  const { context, notifications } = createContext({ cwd: join(directory, "project") });
  await command.handler("profile work", context);

  const configPath = join(process.env.PI_CODING_AGENT_DIR, CONFIG_FILENAME);
  assert.deepEqual(await readConfig(configPath), {
    kind: "valid",
    path: configPath,
    config: { selectedProfile: "work" },
  });
  assert.deepEqual(notifications, [{ message: "In My Voice profile selected: work.", type: "info" }]);
  assert.equal(requests.length, 0);
  await command.handler("draft", context);
  assert.match(requests[0]!, /Selected profile: "work"/);
  assert.doesNotMatch(requests[0]!, /private profile contents/);
});

test("/imv profile lists profiles through Pi selection when no name is supplied", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "imv-extension-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const previousAgentDir = process.env.PI_CODING_AGENT_DIR;
  const previousProfileDir = process.env.IN_MY_VOICE_PROFILE_DIR;
  process.env.PI_CODING_AGENT_DIR = join(directory, "agent");
  process.env.IN_MY_VOICE_PROFILE_DIR = join(directory, "profiles");
  t.after(() => {
    if (previousAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = previousAgentDir;
    if (previousProfileDir === undefined) delete process.env.IN_MY_VOICE_PROFILE_DIR;
    else process.env.IN_MY_VOICE_PROFILE_DIR = previousProfileDir;
  });

  await mkdir(process.env.IN_MY_VOICE_PROFILE_DIR);
  await writeFile(join(process.env.IN_MY_VOICE_PROFILE_DIR, "academic.json"), "private profile contents", "utf8");

  const { command } = createExtension();
  const { context, selectedTitles } = createContext({
    cwd: join(directory, "project"),
    selectAnswers: ["academic"],
  });
  await command.handler("profile", context);

  assert.deepEqual(selectedTitles, ["Select In My Voice profile"]);
});

test("each flow starts one agent turn without displaying the workflow", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "imv-extension-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const previousAgentDir = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = join(directory, "agent");
  t.after(() => {
    if (previousAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = previousAgentDir;
  });

  const { command, requests } = createExtension();
  const { context } = createContext({ cwd: join(directory, "project") });
  await command.handler("capture", context);
  await command.handler("organize", context);
  await command.handler("draft", context);
  await command.handler("revise First line\n\nSecond line", context);

  assert.equal(requests.length, 4);
  assert.match(requests[0]!, /# Flow: Guided Profile Setup/);
  assert.match(requests[0]!, /# Flow: Capture Or Update A Voice Profile/);
  assert.match(requests[0]!, /one question at a time/);
  assert.match(requests[1]!, /# Flow: Organize Writing Samples/);
  assert.match(requests[2]!, /# Flow: Draft In A Captured Voice/);
  assert.match(requests[3]!, /# Flow: Revise For Voice Fidelity/);
  assert.ok(requests[3]!.endsWith("First line\n\nSecond line"));
});

test("commands do nothing outside TUI mode", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "imv-extension-"));
  t.after(() => rm(directory, { recursive: true, force: true }));

  const { command, requests } = createExtension();
  const { context, notifications } = createContext({ cwd: directory, mode: "print" });
  await command.handler("draft", context);

  assert.deepEqual(requests, []);
  assert.deepEqual(notifications, []);
});
