import { sign as signApplication, type SignOptions } from "@electron/osx-sign";

export default async function sign(options: SignOptions): Promise<void> {
  const selfSignIdentity = process.env.T3CODE_DESKTOP_MAC_SIGN_IDENTITY?.trim();
  if (options.identity === "-" && selfSignIdentity) {
    // Not an Apple identity, so it is neither notarized nor timestamped. The hardened runtime
    // only matters for notarization and would hold this build to library validation.
    const optionsForFile = options.optionsForFile;
    await signApplication({
      ...options,
      identity: selfSignIdentity,
      identityValidation: false,
      batchCodesignCalls: true,
      optionsForFile: (filePath, context) => ({
        ...optionsForFile?.(filePath, context),
        hardenedRuntime: false,
        timestamp: "none",
      }),
    });
    return;
  }
  await signApplication({ ...options, batchCodesignCalls: true });
}
