Workers accepts individual static assets up to [25 MiB](https://developers.cloudflare.com/workers/platform/limits/).
Vite normally copies `public/` into the client build unchanged. Check the size
before HTTP compression. Test the final build output when a file is near the
limit, especially after re-exporting models, maps or other media.

Keep editable originals outside the published directory. Prefer lossless
packing or removing unused metadata when reducing a large asset. Verify the
consumer still loads the result and refresh any integrity hashes.

This practice reads the Git tree only. It covers tracked regular files under
each `public/` beside a `cloudflare.config.ts`, including nested apps. It
cannot see generated files, expanded Git LFS objects or alternate output
directories. It does not interpret build transforms or ignore files. Check
the actual deployment output before changing an intentionally excluded file.
