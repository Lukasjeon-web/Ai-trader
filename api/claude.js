// Vercel function: /api/claude
import { handleClaude } from '../lib/core.js';
export const config = { maxDuration: 300 };
export default function handler(req, res) { return handleClaude(req, res); }
