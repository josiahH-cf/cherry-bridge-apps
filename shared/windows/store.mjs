// Packs the same program as a Store package (MSIX), signed with a certificate for this one test.
import { cpSync, mkdirSync, mkdtempSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { run } from "../build/lib.mjs";

const escape = (text) => text.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
const PICTURES = ["StoreLogo.png", "Square150x150Logo.png", "Square44x44Logo.png"];

/** What Windows reads about a package. The Store gives the real identity later. */
export function manifest({ name, publisher, displayName, line, version, program }) {
  return `<?xml version="1.0" encoding="utf-8"?>
<Package
  xmlns="http://schemas.microsoft.com/appx/manifest/foundation/windows10"
  xmlns:uap="http://schemas.microsoft.com/appx/manifest/uap/windows10"
  xmlns:rescap="http://schemas.microsoft.com/appx/manifest/foundation/windows10/restrictedcapabilities"
  IgnorableNamespaces="uap rescap">
  <Identity Name="${escape(name)}" Publisher="${escape(publisher)}" Version="${version}.0" ProcessorArchitecture="x64" />
  <Properties>
    <DisplayName>${escape(displayName)}</DisplayName>
    <PublisherDisplayName>Cherry Bridge</PublisherDisplayName>
    <Logo>Assets\\StoreLogo.png</Logo>
  </Properties>
  <Dependencies>
    <TargetDeviceFamily Name="Windows.Desktop" MinVersion="10.0.19041.0" MaxVersionTested="10.0.26100.0" />
  </Dependencies>
  <Resources>
    <Resource Language="en-us" />
  </Resources>
  <Applications>
    <Application Id="App" Executable="${escape(program)}.exe" EntryPoint="Windows.FullTrustApplication">
      <uap:VisualElements
        DisplayName="${escape(displayName)}"
        Description="${escape(line)}"
        BackgroundColor="transparent"
        Square150x150Logo="Assets\\Square150x150Logo.png"
        Square44x44Logo="Assets\\Square44x44Logo.png" />
    </Application>
  </Applications>
  <Capabilities>
    <rescap:Capability Name="runFullTrust" />
  </Capabilities>
</Package>
`;
}

/** The newest copy of one of Microsoft's own tools for developers. */
function kit(tool) {
  const folder = path.join(process.env["ProgramFiles(x86)"], "Windows Kits/10/bin");
  const versions = readdirSync(folder).filter((name) => /^10\./.test(name));
  versions.sort((a, b) => a.localeCompare(b, "en", { numeric: true }));
  return path.join(folder, versions.at(-1), "x64", tool);
}

const powershell = (script) => run("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script], { stdio: ["ignore", "pipe", "inherit"] });

export function packStoreCopy(app, version, program, out) {
  const name = `CherryBridge.${app.id.replaceAll("-", "")}`;
  const publisher = "CN=Cherry Bridge Test";
  const layout = mkdtempSync(path.join(tmpdir(), "store-"));
  mkdirSync(path.join(layout, "Assets"));
  cpSync(program, path.join(layout, `${app.program}.exe`));
  for (const picture of PICTURES) cpSync(path.join(app.folder, "icons", picture), path.join(layout, "Assets", picture));
  writeFileSync(path.join(layout, "AppxManifest.xml"), manifest({ name, publisher, displayName: app.name, line: app.line, version, program: app.program }));

  mkdirSync(out, { recursive: true });
  const file = `${app.name.replaceAll(" ", "-")}_${version}_store-test.msix`;
  const signer = "store-test.cer";
  run(kit("makeappx.exe"), ["pack", "/o", "/h", "SHA256", "/d", layout, "/p", path.join(out, file)]);
  // The private half stays in this machine's own store and disappears with the machine.
  const thumbprint = powershell(`
    $ErrorActionPreference = 'Stop'
    $c = New-SelfSignedCertificate -Type Custom -Subject '${publisher}' -KeyUsage DigitalSignature -CertStoreLocation Cert:\\CurrentUser\\My -NotAfter (Get-Date).AddDays(30) -TextExtension @('2.5.29.37={text}1.3.6.1.5.5.7.3.3', '2.5.29.19={text}')
    Export-Certificate -Cert $c -FilePath '${path.join(out, signer)}' | Out-Null
    $c.Thumbprint`);
  run(kit("signtool.exe"), ["sign", "/fd", "SHA256", "/sha1", thumbprint, path.join(out, file)]);
  return { name, file, signer };
}
