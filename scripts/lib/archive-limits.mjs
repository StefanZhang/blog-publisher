// Independent caps: 768 MiB public payload, 816 MiB expanded including
// private reports, and a bounded margin for incompressible ZIP members.
export const MAX_ARCHIVE_BYTES = 832 * 1024 * 1024;
