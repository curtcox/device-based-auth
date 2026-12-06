/**
 * Windows distribution (`winget`) and Windows On-Device Agent Registry (ODR) manifest builders
 * for `dba` (STATUS B15 MS12 §12.5).
 *
 * Registers `dba mcp` with the Windows On-Device Agent Registry so Windows AI agents reach
 * devicebasedauth.org, hashbin.org, cronly.org and subetha.org using the TPM-held device key
 * (S13) with DPoP proofs — no bearer tokens or API keys stored in agent config.
 */

export const WINGET_PACKAGE_ID = 'DeviceBasedAuth.DBA';
export const WINGET_MANIFEST_VERSION = '1.9.0';

const ALLOWED_SITES = new Set(['dba', 'gateway', 'hashbin', 'cronly', 'subetha']);
const SAFE_PROFILE = /^[A-Za-z0-9._-]{1,64}$/;
const SAFE_VERSION = /^\d+\.\d+\.\d+(?:-[A-Za-z0-9.-]+)?$/;
const SHA256_HEX = /^[0-9A-F]{64}$/i;

/**
 * Build a Windows On-Device Agent Registry MCP server manifest for `dba mcp` (MS12 §12.5).
 */
export function buildWindowsAgentManifest({
  site = 'gateway',
  profile = 'default',
  command = 'dba',
  version = '0.1.0'
} = {}) {
  const cleanSite = String(site || 'gateway').trim().toLowerCase();
  if (!ALLOWED_SITES.has(cleanSite)) {
    throw new Error(`Unsupported MCP site "${site}"; expected one of ${[...ALLOWED_SITES].join(', ')}`);
  }
  const cleanProfile = String(profile || 'default').trim();
  if (!SAFE_PROFILE.test(cleanProfile)) {
    throw new Error('profile must be 1–64 safe characters');
  }
  if (!SAFE_VERSION.test(String(version))) {
    throw new Error('version must be a semver string');
  }

  const args = ['mcp', '--site', cleanSite];
  if (cleanProfile !== 'default') args.unshift('--profile', cleanProfile);

  return {
    schema_version: '1.0',
    package_id: WINGET_PACKAGE_ID,
    server_id: `org.devicebasedauth.mcp.${cleanSite}`,
    display_name: cleanSite === 'gateway' ? 'devicebasedauth.org (all sites)' : `devicebasedauth.org (${cleanSite})`,
    description: 'Device-bound MCP stdio bridge backed by the Windows TPM / DPAPI device key (no static secrets).',
    version: String(version),
    transport: {
      type: 'stdio',
      command: String(command || 'dba'),
      args
    },
    security: {
      key_protection: 'windows-tpm-or-dpapi',
      approval_origin: 'https://devicebasedauth.org',
      remote_hosts: [
        'devicebasedauth.org',
        'hashbin.org',
        'cronly.org',
        'subetha.org'
      ]
    }
  };
}

/**
 * Generate the three-file `microsoft/winget-pkgs` manifest set for `@devicebasedauth/cli` (MS12 §12.5).
 */
export function buildWingetManifests({
  version = '0.1.0',
  installerUrl = `https://github.com/curtcox/device-based-auth/releases/download/cli-v${version}/dba-windows-x64.zip`,
  sha256 = '0'.repeat(64)
} = {}) {
  if (!SAFE_VERSION.test(String(version))) throw new Error('version must be a semver string');
  const u = new URL(String(installerUrl));
  if (u.protocol !== 'https:') throw new Error('installerUrl must use https');
  if (!SHA256_HEX.test(String(sha256))) throw new Error('sha256 must be 64 hex characters');

  const id = WINGET_PACKAGE_ID;
  const mv = WINGET_MANIFEST_VERSION;

  const versionYaml = [
    `# yaml-language-server: $schema=https://aka.ms/winget-manifest.version.${mv}.schema.json`,
    `PackageIdentifier: ${id}`,
    `PackageVersion: ${version}`,
    'DefaultLocale: en-US',
    'ManifestType: version',
    `ManifestVersion: ${mv}`,
    ''
  ].join('\n');

  const localeYaml = [
    `# yaml-language-server: $schema=https://aka.ms/winget-manifest.defaultLocale.${mv}.schema.json`,
    `PackageIdentifier: ${id}`,
    `PackageVersion: ${version}`,
    'PackageLocale: en-US',
    'Publisher: devicebasedauth.org',
    'PublisherUrl: https://devicebasedauth.org',
    'PublisherSupportUrl: https://devicebasedauth.org/docs/',
    'PrivacyUrl: https://devicebasedauth.org/privacy.html',
    'PackageName: devicebasedauth.org CLI (dba)',
    'PackageUrl: https://github.com/curtcox/device-based-auth',
    'License: MIT',
    'ShortDescription: Enroll devices, inspect and use devicebasedauth.org credentials, and run the local dba mcp bridge.',
    'Tags:',
    '  - auth',
    '  - cli',
    '  - dpop',
    '  - mcp',
    '  - tpm',
    'ManifestType: defaultLocale',
    `ManifestVersion: ${mv}`,
    ''
  ].join('\n');

  const installerYaml = [
    `# yaml-language-server: $schema=https://aka.ms/winget-manifest.installer.${mv}.schema.json`,
    `PackageIdentifier: ${id}`,
    `PackageVersion: ${version}`,
    'InstallerType: zip',
    'NestedInstallerType: portable',
    'NestedInstallerFiles:',
    '  - RelativeFilePath: dba.cmd',
    '    PortableCommandAlias: dba',
    'Commands:',
    '  - dba',
    'Installers:',
    '  - Architecture: x64',
    `    InstallerUrl: ${u.toString()}`,
    `    InstallerSha256: ${String(sha256).toUpperCase()}`,
    'ManifestType: installer',
    `ManifestVersion: ${mv}`,
    ''
  ].join('\n');

  return {
    [`${id}.yaml`]: versionYaml,
    [`${id}.locale.en-US.yaml`]: localeYaml,
    [`${id}.installer.yaml`]: installerYaml
  };
}
