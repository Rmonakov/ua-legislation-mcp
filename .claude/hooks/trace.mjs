// Хук SubagentStart / SubagentStop: записує в бортовий журнал заводика, який агент почав і закінчив роботу (scripts/lib/factory-log.mjs).
// Лише показує: нічого не дозволяє й не забороняє, завжди завершується з кодом 0. Межі тримає guard.mjs.

import { branchOf, note } from '../../scripts/lib/factory-log.mjs';

// architect — давня назва designer (до 17.12.2026): її ще можуть запустити копії зі старими інструкціями.
const ROLES = new Set(['designer', 'architect', 'implementer', 'reviewer', 'rules-reviewer']);

try {
  let text = '';
  for await (const chunk of process.stdin) text += chunk;
  const e = JSON.parse(text);
  const kind = { SubagentStart: 'agent-start', SubagentStop: 'agent-end' }[e.hook_event_name];
  if (kind && ROLES.has(e.agent_type)) note({ kind, role: e.agent_type, id: String(e.agent_id || e.agent_type), branch: branchOf(e.cwd || process.cwd()) });
} catch {
  // Журнал не вартий того, щоб через нього зупинялася робота.
}
process.exitCode = 0;
