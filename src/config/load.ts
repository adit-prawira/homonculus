import fs from "node:fs";
import path from "node:path";
import { parseConfig, type HomonculusConfig } from "./schema.js";
import { repoRoot, remoteInfo } from "../workspace/git.js";

export const CONFIG_FILENAME = "homonculus.json";

export interface LoadedConfig {
  config: HomonculusConfig;
  /** Target repo working directory (git root). */
  root: string;
  /** owner/name */
  repo: string;
  configPath: string;
}

export function loadConfig(cwd: string): LoadedConfig {
  const root = repoRoot(cwd);
  const configPath = path.join(root, CONFIG_FILENAME);
  if (!fs.existsSync(configPath)) {
    throw new Error(`No ${CONFIG_FILENAME} found in ${root}. Run 'homonculus init' first.`);
  }
  let raw: unknown;
  try {
    raw = JSON.parse(fs.readFileSync(configPath, "utf8"));
  } catch (err) {
    throw new Error(`Invalid JSON in ${configPath}: ${(err as Error).message}`);
  }
  let config: HomonculusConfig;
  try {
    config = parseConfig(raw);
  } catch (err) {
    throw new Error(`Invalid config in ${configPath}: ${(err as Error).message}`);
  }
  let repo = config.repo;
  if (!repo) {
    const info = remoteInfo(root);
    repo = `${info.owner}/${info.name}`;
  }
  return { config, root, repo, configPath };
}