/** Chạy kiểm định trong luồng nền để giao diện không đứng khi card lớn. */
import { runFullQaAudit } from './qa-engine.js';
import { setRuntimeSchema } from './schema-parser.js';
import { thScriptList, thScriptsSignature } from './th-scripts.js';
import { runtimeSchemaResult } from './th-runner.js';

self.onmessage = ({ data: { seq, card } }) => {
  try {
    const tree = card.data?.extensions?.tavern_helper?.scripts || [];
    const rt = card.thRuntime;
    setRuntimeSchema(thScriptList(tree), rt && rt.signature === thScriptsSignature(tree) ? runtimeSchemaResult(rt) : null);
    self.postMessage({ seq, qa: runFullQaAudit(card) });
  } catch (err) {
    self.postMessage({ seq, error: String(err?.stack || err) });
  }
};
