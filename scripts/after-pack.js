// electron-builder afterPack hook.
// On Windows, electron-builder sets the exe icon itself (rcedit). When building on Linux/macOS
// that step needs wine, so instead we patch the icon + version info with resedit (pure JS).
const fs = require('fs');
const path = require('path');

exports.default = async function afterPack(ctx) {
  if (ctx.electronPlatformName !== 'win32' || process.platform === 'win32') return;
  const { NtExecutable, NtExecutableResource, Resource, Data } = await import('resedit');
  const pkg = ctx.packager.appInfo;
  const exe = path.join(ctx.appOutDir, `${pkg.productFilename}.exe`);
  const icoFile = path.join(ctx.packager.projectDir, 'build', 'icon.ico');

  const bin = NtExecutable.from(fs.readFileSync(exe), { ignoreCert: true });
  const res = NtExecutableResource.from(bin);

  const ico = Data.IconFile.from(fs.readFileSync(icoFile));
  const groups = Resource.IconGroupEntry.fromEntries(res.entries);
  const groupId = groups.length ? groups[0].id : 1;
  const lang = groups.length ? groups[0].lang : 1033;
  Resource.IconGroupEntry.replaceIconsForResource(res.entries, groupId, lang, ico.icons.map(i => i.data));

  const vi = Resource.VersionInfo.fromEntries(res.entries)[0];
  if (vi) {
    const v = pkg.version.split('.').map(Number);
    vi.setFileVersion(v[0], v[1], v[2], 0);
    vi.setProductVersion(v[0], v[1], v[2], 0);
    const l = vi.getAllLanguagesForStringValues()[0] || { lang: 1033, codepage: 1200 };
    vi.setStringValues(l, {
      FileDescription: pkg.productName, ProductName: pkg.productName, CompanyName: 'BunBop',
      OriginalFilename: `${pkg.productFilename}.exe`, InternalName: pkg.productName,
      FileVersion: pkg.version, ProductVersion: pkg.version, LegalCopyright: '© BunBop'
    });
    vi.outputToResourceEntries(res.entries);
  }
  res.outputResource(bin);
  fs.writeFileSync(exe, Buffer.from(bin.generate()));
  console.log('  • patched exe icon + version info (resedit)');
};
