import { Sandbox } from '@vercel/sandbox';

// The setup machine downloads packages. Customer documents are handled by
// separate, disposable sandboxes with outbound networking disabled.
const sandbox = await Sandbox.create({
  persistent: false, timeout: 360_000, resources: { vcpus: 1 },
  tags: { purpose: 'office-converter-setup' },
});

try {
  const install = await sandbox.runCommand({
    cmd: 'bash',
    args: ['-euc', `
      cat /etc/os-release
      command -v apt-get
      sudo apt-get update -qq
      sudo env DEBIAN_FRONTEND=noninteractive apt-get install -y -qq --no-install-recommends \\
        libreoffice-writer-nogui libreoffice-calc-nogui libreoffice-impress-nogui \\
        fonts-liberation fonts-crosextra-carlito fonts-crosextra-caladea fonts-noto-core poppler-utils python3-pil
      sudo apt-get clean
      /usr/bin/libreoffice --version
      pdfinfo -v
      /usr/bin/python3 -c "from PIL import Image; print(Image.__version__)"
    `],
    stdout: process.stdout, stderr: process.stderr, timeoutMs: 300_000,
  });
  if (install.exitCode !== 0) throw new Error(`LibreOffice installation exited with code ${install.exitCode}.`);

  const snapshot = await sandbox.snapshot({ expiration: 0 });
  console.log(`OFFICE_SNAPSHOT_ID=${snapshot.snapshotId}`);
} finally {
  await sandbox.stop().catch(() => {});
}
