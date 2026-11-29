/**
 * Load environment files for CLI scripts the way Next.js does for the app:
 * `.env.local` (real values, git-ignored) first, then `.env`. Variables
 * already set in the shell always win.
 */
import { config } from "dotenv";

config({ path: ".env.local", quiet: true });
config({ path: ".env", quiet: true });
