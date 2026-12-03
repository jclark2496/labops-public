"use strict";
// Microsoft 365 Management Activity records. Field shape follows the proven Initech builders
// (586/586 records kept their original timestamps through HTTP Ingest).
const OPS = {
  Exchange: { op: "MailItemsAccessed", recordType: 50 },
  SharePoint: { op: "FileAccessed", recordType: 6 },
  MicrosoftTeams: { op: "TeamsSessionStarted", recordType: 25 },
  OneDrive: { op: "FileSyncDownloadedFull", recordType: 6 },
  AzureActiveDirectory: { op: "Consent to application.", recordType: 15 },
};
function buildM365(i) {
  const base = { CreationTime: new Date(i.at).toISOString().replace(/\.\d{3}Z$/, ""), Id: i.id, Operation: i.operation,
    OrganizationId: i.organizationId, RecordType: i.recordType, ResultStatus: "Succeeded", UserKey: i.upn, UserType: 0,
    Version: 1, Workload: i.workload, ClientIP: i.ip, UserId: i.upn, labops_simulation: true };
  if (i.workload === "SharePoint" || i.workload === "OneDrive")
    return { ...base, ObjectId: i.objectId, SiteUrl: i.siteUrl, SourceFileName: i.file, UserAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64)" };
  if (i.workload === "AzureActiveDirectory" && /consent/i.test(i.operation || ""))
    return { ...base, RecordType: 15, ObjectId: i.appId || i.appName, Target: [{ ID: i.appName, Type: 1 }],
      ModifiedProperties: [{ Name: "ConsentContext.IsAdminConsent", NewValue: String(!!i.adminConsent) }],
      ExtendedProperties: [{ Name: "additionalDetails", Value: `scope=${i.scopes || "User.Read Mail.Read offline_access"}` }],
      ApplicationId: i.appId || null, OrganizationName: i.domain };
  if (i.workload === "Exchange" && i.operation === "New-InboxRule")
    return { ...base, ResultStatus: "True", RecordType: 1, ObjectId: `${i.upn}\\${i.ruleName}`, ExternalAccess: false,
      OrganizationName: i.domain, Parameters: [{ Name: "Name", Value: i.ruleName }, { Name: "ForwardTo", Value: i.forwardTo }] };
  if (i.workload === "Copilot" || i.operation === "CopilotInteraction")
    return { ...base, Workload: "Copilot", Operation: "CopilotInteraction", RecordType: i.recordType || 261,
      OrganizationName: i.domain, ClientRegion: "US", CopilotLogVersion: "1.0",
      CopilotEventData: { AppHost: i.appHost || "M365App", ThreadId: i.id, MessageIds: [i.id + "-m1"],
        AccessedResources: [], ModelTransparencyDetails: [{ ModelProviderName: "Microsoft", ModelName: "Copilot" }] } };
  if (i.workload === "SecurityComplianceCenter" || i.operation === "DLPRuleMatch")
    return { ...base, Workload: "SecurityComplianceCenter", Operation: "DLPRuleMatch", RecordType: i.recordType || 13,
      OrganizationName: i.domain, ObjectId: i.file || "document.docx",
      PolicyDetails: [{ PolicyName: i.policy || "GenAI DLP", Rules: [{ RuleName: i.ruleName || "Sensitive to AI" }] }],
      SensitiveInfoTypeData: [{ SensitiveInfoTypeName: "Credit Card Number" }],
      SharePointMetaData: { FileName: i.file || "document.docx", FilePathUrl: `https://example.sharepoint.com/${i.file || "document.docx"}` } };
  if (i.workload === "OneDrive" && i.operation === "SharingSet")
    return { ...base, Workload: "OneDrive", Operation: "SharingSet", RecordType: i.recordType || 14,
      ObjectId: i.objectId, SiteUrl: i.siteUrl, SourceFileName: i.file, UserAgent: "Mozilla/5.0",
      TargetUserOrGroupType: "Anonymous", TargetUserOrGroupName: "Anyone with the link" };
  if (i.workload === "MicrosoftTeams")
    return { ...base, Workload: "MicrosoftTeams", Operation: i.operation || "MemberAdded", RecordType: i.recordType || 25,
      OrganizationName: i.domain, ObjectId: "19:meeting_labops@thread.v2",
      Members: [{ DisplayName: "External Partner", UPN: "partner@external.example", Role: 1 }] };
  return base;
}
function fromEvent(ev, ctx) {
  const { person, ip, uuid, world } = ctx;
  const w = ev.attrs.workload, spec = OPS[w] || { op: ev.attrs.operation, recordType: 1 };
  const site = person.department.toLowerCase();
  return JSON.stringify(buildM365({ at: ev.atMs, id: uuid("m365", ev.id), operation: ev.attrs.operation || spec.op,
    recordType: spec.recordType, organizationId: uuid("m365-org", world.domain), upn: person.upn, workload: w, ip: ctx.egressIp || ip,
    domain: world.domain, ruleName: ev.attrs.ruleName, forwardTo: ev.attrs.forwardTo,
    objectId: `https://${world.domain.split(".")[0]}.sharepoint.com/sites/${site}/Shared Documents/${ev.attrs.file || "Notes.docx"}`,
    siteUrl: `https://${world.domain.split(".")[0]}.sharepoint.com/sites/${site}/`, file: ev.attrs.file || "Notes.docx" }));
}
module.exports = { buildM365, fromEvent, OPS };
