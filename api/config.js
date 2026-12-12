// Vercel function: /api/config
import { handleConfig } from '../lib/core.js';
export const config = { maxDuration: 300 };
export default function handler(req, res) { return handleConfig(req, res); }
