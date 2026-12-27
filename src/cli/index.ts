#!/usr/bin/env node
import { Command } from "commander";
import { setLogLevel, log } from "../util/log.js";
import {
  approveCommand,
  doCommand,
  initCommand,
  logsCommand,
  rejectCommand,
  statusCommand,
  verifyInitCommand,
  type GlobalOpts,
} from "./commands.js";

const program = new Command();

program
  .name("homonculus")
  .description("A project-agnostic software factory: GitHub issue in, reviewed PR out.")
  .version("0.1.0")
  .option("--cwd <dir>", "target repo directory (default: current directory)")
  .option("-v, --verbose", "debug logging (includes agent tool activity)");

function globals(cmd: Command): GlobalOpts {
  const opts = program.opts<{ cwd?: string; verbose?: boolean }>();
  if (opts.verbose) setLogLevel("debug");
  return { cwd: opts.cwd, verbose: opts.verbose, ...cmd.opts() };
}

function wrap(fn: (this: Command, ...args: never[]) => unknown) {
  return async function (this: Command, ...args: unknown[]) {
    try {
      await fn.apply(this, args as never[]);
    } catch (err) {
      log.error((err as Error).message);
      if (program.opts().verbose) console.error(err);
      process.exitCode = 1;
    }
  };
}

program
  .command("init")
  .description("scaffold homonculus.json in the target repo (detects test/lint/build commands)")
  .option("--force", "overwrite existing config")
  .action(wrap(function (this: Command) {
    initCommand(globals(this));
  }));

const verify = program.command("verify").description("behavioral verification tooling");
verify
  .command("init")
  .description("generate a per-repo verification skill that drives the real app (uses model credits)")
  .action(wrap(function (this: Command) {
    return verifyInitCommand(globals(this));
  }));

program
  .command("do <issue>")
  .description("drive one GitHub issue through the factory: spec → plan → approval → execute → verify → review → PR")
  .option("--auto-approve", "skip the plan approval gate for this run")
  .option("--no-wait", "exit at the approval gate instead of polling for approval")
  .action(wrap(function (this: Command, issue: string) {
    return doCommand(issue, globals(this));
  }));

program
  .command("approve <issue>")
  .description("approve the pending plan locally (a waiting 'do' continues automatically)")
  .action(wrap(function (this: Command, issue: string) {
    approveCommand(issue, globals(this));
  }));

program
  .command("reject <issue>")
  .description("reject the pending plan and cancel the item")
  .option("--reason <text>", "why the plan was rejected")
  .action(wrap(function (this: Command, issue: string) {
    rejectCommand(issue, globals(this));
  }));

program
  .command("status [issue]")
  .description("show factory items and their states")
  .option("--json", "output items as a JSON array")
  .action(wrap(function (this: Command, issue?: string) {
    statusCommand(issue, globals(this));
  }));

program
  .command("logs <issue>")
  .description("show the audit trail for an item")
  .option("--tail <n>", "number of events", "50")
  .action(wrap(function (this: Command, issue: string) {
    logsCommand(issue, globals(this));
  }));

program
  .command("run")
  .description("daemon: poll labeled issues and drive them automatically (coming in M3)")
  .action(() => {
    log.warn("the intake daemon is not implemented yet (M3). Use 'homonculus do <issue#>' for now.");
    process.exitCode = 1;
  });

program.parseAsync(process.argv).catch((err) => {
  log.error((err as Error).message);
  process.exitCode = 1;
});
