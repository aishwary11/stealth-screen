/**
 * Environment bootstrap.
 *
 * Imported before any module that reads process.env during construction
 * (the LLM and speech singletons do). Uses Node's built-in .env parser, so
 * the app no longer needs the dotenv dependency.
 *
 * Both the project .env and the resolved userData .env are loaded, matching
 * the old dotenv setup: the project file covers `npm run dev`, ENV_PATH
 * covers portable builds whose cwd is the extraction directory. Existing
 * process.env values win, just as dotenv's default no-override behaviour.
 */
import { app } from "electron";
import fs from "node:fs";
import path from "node:path";

function resolveEnvPath(): string {
  try {
    const userDataEnv = path.join(app.getPath("userData"), ".env");
    const projectEnv = path.join(process.cwd(), ".env");
    if (!fs.existsSync(userDataEnv) && fs.existsSync(projectEnv)) {
      return projectEnv;
    }
    return userDataEnv;
  } catch (error) {
    // On packaged macOS builds, app.getPath() may throw.
    console.error("Could not resolve the userData .env path:", error);
    return path.join(process.cwd(), ".env");
  }
}

export const ENV_PATH = resolveEnvPath();

for (const envPath of new Set([path.join(process.cwd(), ".env"), ENV_PATH])) {
  if (!fs.existsSync(envPath)) continue;
  try {
    process.loadEnvFile(envPath);
  } catch (error) {
    console.error("Could not load " + envPath + ":", error);
  }
}
