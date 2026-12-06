const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { test } = require("node:test");
const { findOneDrive, parseRegistry, parseTeamLink, resolveTeamLink } = require("../../out/rules/imported/oneDriveFolders.js");

/** A computer with a personal OneDrive, a work OneDrive and a synchronized team library. */
async function computer(context) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "cimp-onedrive-"));
  context.after(() => fs.rm(root, { recursive: true, force: true }));
  const personal = path.join(root, "OneDrive");
  const work = path.join(root, "OneDrive - Contoso");
  const library = path.join(root, "Contoso", "Team - Documents");
  for (const folder of [personal, work, path.join(library, "CIMP", "Rules"), path.join(work, "Shortcut Rules")]) {
    await fs.mkdir(folder, { recursive: true });
  }
  const registry = {
    "HKCU\\Software\\Microsoft\\OneDrive\\Accounts": [
      "",
      "HKEY_CURRENT_USER\\Software\\Microsoft\\OneDrive\\Accounts\\Personal",
      `    UserFolder    REG_SZ    ${personal}`,
      "    Empty    REG_SZ    ",
      "",
      "HKEY_CURRENT_USER\\Software\\Microsoft\\OneDrive\\Accounts\\Business1",
      `    UserFolder    REG_SZ    ${work}`,
      `    DisplayName    REG_SZ    Contoso`,
      "",
    ].join("\r\n"),
    "HKCU\\Software\\SyncEngines\\Providers\\OneDrive": [
      "HKEY_CURRENT_USER\\Software\\SyncEngines\\Providers\\OneDrive\\Personal",
      `    MountPoint    REG_SZ    ${personal}`,
      "    UrlNamespace    REG_SZ    https://d.docs.live.net",
      "    CID    REG_SZ    0137f8afc827224b",
      "",
      "HKEY_CURRENT_USER\\Software\\SyncEngines\\Providers\\OneDrive\\abc",
      `    MountPoint    REG_SZ    ${library}`,
      "    UrlNamespace    REG_SZ    https://contoso.sharepoint.com/sites/Team/Shared Documents/",
      "",
      "HKEY_CURRENT_USER\\Software\\SyncEngines\\Providers\\OneDrive\\gone",
      `    MountPoint    REG_SZ    ${path.join(root, "removed")}`,
      "    UrlNamespace    REG_SZ    https://contoso.sharepoint.com/sites/Old/Shared Documents/",
    ].join("\r\n"),
  };
  const locations = await findOneDrive({
    env: { OneDrive: personal, OneDriveCommercial: `${work}${path.sep}` },
    home: root,
    platform: "win32",
    queryRegistry: async (key) => registry[key] ?? "",
  });
  return { root, personal, work, library, locations };
}

test("reads keys and values from the registry output", () => {
  const keys = parseRegistry("HKEY_CURRENT_USER\\A\r\n    Mount Point    REG_SZ    C:\\x y\r\n    Flags    REG_DWORD    0x0\r\n    None    REG_SZ\r\n");
  assert.deepEqual(keys.get("HKEY_CURRENT_USER\\A"), { "Mount Point": "C:\\x y", Flags: "0x0", None: "" });
});

test("finds the OneDrive folders and synchronized libraries that exist", async (context) => {
  const { personal, work, library, locations } = await computer(context);
  assert.deepEqual(locations.folders, [work, personal, library]);
  assert.deepEqual(locations.libraries, [
    { url: "https://d.docs.live.net/0137f8afc827224b", folder: personal },
    { url: "https://contoso.sharepoint.com/sites/Team/Shared Documents", folder: library },
  ]);
});

test("finds nothing without OneDrive", async () => {
  const locations = await findOneDrive({ env: {}, home: os.tmpdir(), platform: "linux", queryRegistry: async () => "" });
  assert.deepEqual(locations, { folders: [], libraries: [] });
});

test("reads the folder from the links that SharePoint shows", () => {
  const folder = { origin: "https://contoso.sharepoint.com", path: "/sites/Team/Shared Documents/CIMP/Rules" };
  assert.deepEqual(parseTeamLink("https://contoso.sharepoint.com/sites/Team/Shared%20Documents/CIMP/Rules/"), folder);
  assert.deepEqual(
    parseTeamLink("https://contoso.sharepoint.com/sites/Team/Shared%20Documents/Forms/AllItems.aspx?id=%2Fsites%2FTeam%2FShared%20Documents%2FCIMP%2FRules&viewid=1"),
    folder,
  );
  assert.deepEqual(parseTeamLink(" https://contoso.sharepoint.com/:f:/r/sites/Team/Shared%20Documents/CIMP/Rules?csf=1&web=1 "), folder);
  assert.equal(parseTeamLink("http://contoso.sharepoint.com/sites/Team"), undefined);
  assert.equal(parseTeamLink("D:\\Team\\Rules"), undefined);
  assert.equal(parseTeamLink("not a link"), undefined);
});

test("finds the synchronized folder of a link", async (context) => {
  const { library, locations } = await computer(context);
  const rules = path.join(library, "CIMP", "Rules");
  assert.equal(await resolveTeamLink("https://contoso.sharepoint.com/sites/Team/Shared%20Documents/CIMP/Rules", locations), rules);
  // Windows does not tell folder names apart by case.
  assert.equal((await resolveTeamLink("https://CONTOSO.sharepoint.com/sites/team/shared%20documents/cimp/rules", locations)).toLowerCase(), rules.toLowerCase());
  assert.equal(
    await resolveTeamLink("https://contoso.sharepoint.com/sites/Team/Shared%20Documents/Forms/AllItems.aspx?id=%2Fsites%2FTeam%2FShared%20Documents%2FCIMP%2FRules", locations),
    rules,
  );
  assert.equal(await resolveTeamLink("https://contoso.sharepoint.com/sites/Team/Shared%20Documents", locations), library);
});

test("finds a library synchronized from one of its folders on", async (context) => {
  const { root, locations } = await computer(context);
  const scoped = path.join(root, "Contoso", "CIMP");
  await fs.mkdir(path.join(scoped, "Rules"), { recursive: true });
  const withScope = { ...locations, libraries: [...locations.libraries, { url: "https://contoso.sharepoint.com/sites/Other/Shared Documents", folder: scoped }] };
  assert.equal(await resolveTeamLink("https://contoso.sharepoint.com/sites/Other/Shared%20Documents/CIMP/Rules", withScope), path.join(scoped, "Rules"));
});

test("finds a shortcut in OneDrive by the name of the folder", async (context) => {
  const { work, locations } = await computer(context);
  assert.equal(await resolveTeamLink("https://fabrikam.sharepoint.com/sites/Partner/Shared%20Documents/Shortcut%20Rules", locations), path.join(work, "Shortcut Rules"));
});

test("does not guess a folder that is not synchronized", async (context) => {
  const { locations } = await computer(context);
  assert.equal(await resolveTeamLink("https://contoso.sharepoint.com/sites/Team/Shared%20Documents/CIMP/Missing", locations), undefined);
  // A sharing link does not name the folder.
  assert.equal(await resolveTeamLink("https://contoso.sharepoint.com/:f:/s/Team/EabcXYZ?e=1", locations), undefined);
  assert.equal(await resolveTeamLink("https://contoso.sharepoint.com/sites/Team/Shared%20Documents/CIMP/%2E%2E/%2E%2E", locations), undefined);
  assert.equal(await resolveTeamLink("https://contoso.sharepoint.com/sites/Old/Shared%20Documents", locations), undefined);
});
