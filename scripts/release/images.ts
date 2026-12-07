// Entry point: npx tsx scripts/release/images.ts <command> ...   (logic lives in imageCli.ts / imageRetention.ts and is unit-tested)
import { defaultManifestPath, main, realDocker } from "./imageCli";

main(process.argv.slice(2), {
  docker: realDocker(),
  manifestPath: defaultManifestPath(),
  now: () => new Date(),
  out: (s) => console.log(s),
  err: (s) => console.error(s),
}).then(
  (code) => process.exit(code),
  (e) => {
    console.error(`ERROR: ${(e as Error).message}`);
    process.exit(1);
  },
);
