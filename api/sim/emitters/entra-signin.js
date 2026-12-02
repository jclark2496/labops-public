"use strict";
// Entra ID interactive sign-in in the Azure Monitor SignInLogs shape that the scoped Entra parser
// mapped to Authentication. Adds deviceDetail.displayName so the parser can map source_host_name.
// For the world tenant (contoso-labs.example), sign-ins (hero logons) arrive through the Entra/ITDR connection;
// this emitter is for synthetic history only and is labelled with labops_simulation.
function buildEntraSignIn(i) {
  const success = i.result !== "failure";
  const resultType = i.resultType !== undefined ? String(i.resultType) : (success ? "0" : "50126");
  const failureReason = i.failureReason || (success ? "Other." : "Invalid username or password.");
  return {
    time: new Date(i.at).toISOString(), tenantId: i.directoryId,
    resourceId: `/tenants/${i.directoryId}/providers/Microsoft.aadiam`, operationName: "Sign-in activity",
    category: "SignInLogs", resultType, resultSignature: success ? "SUCCESS" : "FAILURE",
    callerIpAddress: i.ip, correlationId: i.correlationId, labops_simulation: true,
    properties: {
      id: i.id, createdDateTime: new Date(i.at).toISOString(), correlationId: i.correlationId,
      userId: i.userId, userPrincipalName: i.upn, userDisplayName: i.name,
      appId: i.appId, appDisplayName: i.appName, resourceDisplayName: i.resource || "Office 365 Exchange Online",
      ipAddress: i.ip, clientAppUsed: "Browser", isInteractive: true, conditionalAccessStatus: "success",
      status: { errorCode: success ? 0 : Number(resultType) || 50126, failureReason },
      deviceDetail: { deviceId: i.deviceId || "", displayName: i.hostname, operatingSystem: "Windows10", browser: "Chrome 131.0.0", isCompliant: false, isManaged: false, trustType: "" },
      location: { city: i.city || "Dallas", state: i.state || "Texas", countryOrRegion: i.country || "US" },
      authenticationRequirement: i.authRequirement || "singleFactorAuthentication",
    },
  };
}
function fromEvent(ev, ctx) {
  const { person, device, ip, uuid, world } = ctx;
  const directoryId = uuid("entra-directory", world.domain);
  const correlationId = uuid("entra-corr", ev.id);
  return JSON.stringify(buildEntraSignIn({ at: ev.atMs, directoryId, ip: ctx.egressIp || ip, correlationId, id: uuid("entra-signin", ev.id),
    userId: uuid("entra-user", person.upn), upn: person.upn, name: person.name, appId: uuid("entra-app", "contoso-portal"),
    appName: "Contoso Labs portal", hostname: device.hostname, result: ev.attrs?.result }));
}
module.exports = { buildEntraSignIn, fromEvent };
