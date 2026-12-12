// Vercel function: /api/tool
import { handleTool } from '../lib/core.js';
export const config = { maxDuration: 300 };
export default function handler(req, res) { return handleTool(req, res); }
