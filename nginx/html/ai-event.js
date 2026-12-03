"use strict";

// The order also gives every app a separate SFOS event second in a validation batch.
const aiGroups = [
  ["Assistants & search", [
    ["chat", "ChatGPT", "chatgpt.com"],
    ["claude", "Claude", "claude.ai"],
    ["gemini", "Gemini", "gemini.google.com"],
    ["copilot", "Microsoft Copilot", "copilot.microsoft.com"],
    ["perplexity", "Perplexity", "www.perplexity.ai"],
    ["deepseek", "DeepSeek", "chat.deepseek.com"],
  ]],
  ["Coding & autonomous agents", [
    ["github", "GitHub Copilot", "api.githubcopilot.com"],
    ["cursor", "Cursor", "api2.cursor.sh"],
    ["claude-code", "Claude Code", "api.anthropic.com", "/v1/messages", "Shared Anthropic API"],
    ["openclaw", "OpenClaw", "openclaw.ai"],
    ["hermes", "Hermes Desktop", "hermes-agent.nousresearch.com", "/desktop"],
  ]],
  ["Creative & productivity tools", [
    ["midjourney", "Midjourney", "www.midjourney.com"],
    ["firefly", "Adobe Firefly", "firefly.adobe.com"],
    ["runway", "Runway", "app.runwayml.com"],
    ["eleven", "ElevenLabs", "elevenlabs.io"],
  ]],
  ["Embedded business AI", [
    ["agentforce", "Salesforce Agentforce", "api.salesforce.com", "/einstein/ai-agent/v1/agents", "Shared Salesforce API"],
    ["zoom", "Zoom AI Companion", "ai.zoom.us"],
    ["notion", "Notion AI", "www.notion.so", "/", "Shared Notion workspace"],
    ["servicenow", "ServiceNow Now Assist", "labops-demo.service-now.com", "/", "Fictional ServiceNow instance"],
  ]],
];
const apps = aiGroups.flatMap(([, entries]) => entries);
function buildAiEvent(time = new Date(), persona = {}, id = "chat") {
  const app = apps.find(entry => entry[0] === id);
  if (!app) throw new Error("Unknown AI application");
  return buildFirewallEvent(time, persona, app);
}

function buildFirewallEvent(time, persona, app) {
  const [id, application, domain, path = "/", attribution] = app;
  const date = new Date(time);
  const timestamp = date.toISOString().replace(/\.\d{3}Z$/, "Z");
  const month = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"][date.getUTCMonth()];
  const syslogTime = `${month} ${String(date.getUTCDate()).padStart(2, " ")} ${timestamp.slice(11, 19)}`;
  const { user = "mbrooks@lab.example", sourceIp = "192.0.2.14", workstation = "NS-LT-014",
    firewallName = "NS-FW-LAB", portalDomain = "portal.lab.example" } = persona;
  const action = "Allowed";
  const connectionId = Math.floor(date.getTime() / 1000) % 2147483647;
  const raw = [
    `${syslogTime} 192.0.2.1 device_name="${firewallName}" timestamp="${timestamp.replace("Z", "+0000")}"`,
    'device_model="SFVUNL" device_serial_id="LABSIM000000001" log_id="050901616001"',
    `log_type="Content Filtering" log_component="HTTP" log_subtype="${action}" log_version=1 severity="Information"`,
    'fw_rule_id=7 fw_rule_name="LabOps AI preview" fw_rule_section="Local rule" web_policy_id=1',
    `user_name="${user}" user_group="Lab Workstations" http_category="Information Technology" http_category_type="Acceptable"`,
    `app_name="${application}" url="https://${domain}${path}" http_referer="https://${portalDomain}/lab/applications"`,
    `src_ip="${sourceIp}" dst_ip="203.0.113.80" protocol="TCP" src_port=53142 dst_port=443`,
    `bytes_sent=426 bytes_received=1840 domain="${domain}" http_status="200" content_type="text/html; charset=utf-8"`,
    'http_user_agent="Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"',
    `con_id=${connectionId} activity_name="AI application access" used_quota=0 app_is_cloud="TRUE"`,
    'src_zone_type="LAN" src_zone="LAN" dst_zone_type="WAN" dst_zone="WAN"',
  ].join(" ") + "\n";
  const filename = `labops-${id === "chat" ? "chatgpt" : id}-sfos-${timestamp.replaceAll(":", "-")}.log`;
  return { id, application, attribution, raw, timestamp, user, sourceIp, workstation, domain, action, filename, connectionId };
}

function buildChatGptPilot(time, persona) { return buildAiEvent(time, persona, "chat"); }

if (typeof module !== "undefined" && module.exports) module.exports = { build: buildChatGptPilot, buildAiEvent, buildFirewallEvent, aiGroups };
else globalThis.LabOpsAiEvent = Object.freeze({ build: buildChatGptPilot, buildAiEvent });
