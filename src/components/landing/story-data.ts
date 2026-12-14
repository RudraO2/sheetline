// Real numbers for the landing page scroll story. Nothing here is invented.
// Source: the delivered takeoff of sheet A1.0 (Maine BGS 3809, Health Science Center) on the live site,
// 12 Dec 2026: sheets row 80d8f80e…, 22 quantity lines, Claude Sonnet 5.5 run 41 s, one line edited by the reviewer,
// one meter event `sheets_taken_off`, $6.00. Addendum 4 and 3 facts: docs/GUIDE.md and the Maine BGS addendum letters.

/** Sheet image size (pdf.js render of drawings.pdf page 1 at 2400 px). Overlay coordinates use this space. */
export const SHEET_W = 2400;
export const SHEET_H = 1714;

export const SHEET = {
  number: "A1.0",
  title: "Ground floor plan",
  revision: "0",
  project: "Health Science Center",
  owner: "Maine BGS project 3809",
  scale: '3/16" = 1\'-0"',
  aiSeconds: 41,
  lines: 22,
};

/** The 8 sheets of the sample set, in PDF order. `replaced` = reissued in Addendum 4. */
export const SET = [
  { n: "A1.0", t: "Ground floor plan", src: "/landing/tex/a10-2048.jpg", replaced: false },
  { n: "A1.1", t: "First floor plan", src: "/landing/tex/p2-1024.jpg", replaced: false },
  { n: "A1.2", t: "Second floor plan", src: "/landing/tex/p3-1024.jpg", replaced: false },
  { n: "A4.2", t: "Stair and shaft details", src: "/landing/tex/p4-1024.jpg", replaced: true },
  { n: "A8.0", t: "Ground floor ceiling plan", src: "/landing/tex/p5-1024.jpg", replaced: false },
  { n: "AI0.1", t: "Notes, legends, finish schedules", src: "/landing/tex/p6-1024.jpg", replaced: true },
  { n: "AI1.0", t: "Finish plan, ground floor", src: "/landing/tex/p7-1024.jpg", replaced: true },
  { n: "AI1.2", t: "Finish plan, second floor", src: "/landing/tex/p8-1024.jpg", replaced: true },
] as const;

/** Partition runs as Claude grouped them on A1.0. */
export const WALLS = [
  { type: "S3A", label: "New partitions, sim lab suite", lf: 270 },
  { type: "SF", label: "Furring on existing walls", lf: 58 },
  { type: "Stair", label: "Stair enclosure partitions", lf: 19 },
] as const;

export const TOTAL_LF = WALLS.reduce((s, w) => s + w.lf, 0); // 347

export const COUNTS = [
  { label: "Doors to paint", qty: 11, unit: "EA" },
  { label: "Rooms to paint", qty: 11, unit: "EA" },
  { label: "4x10 boards", qty: 149 + 16 + 11, unit: "boards" }, // 176
  { label: "Finish paint, 2 coats", qty: 38.2, unit: "gal" },
] as const;

/** The one line the reviewer changed on A1.0. */
export const EDIT = { label: "Stair enclosure board area", claude: 380, reviewer: 381, unit: "SF" };

/** Meter event as stored for A1.0 (job id shortened for display). */
export const METER_EVENT = {
  event_name: "sheets_taken_off",
  identifier: "job:96dc3e5d…:sheet:A1.0:rev:0:sheets_taken_off",
  value: 1,
};

// ---------- overlay geometry, in sheet pixels (2400 x 1714) ----------

/** Title block, and the sheet number cell inside it. */
export const TITLE_BLOCK = { x: 2165, y: 1348, w: 200, h: 330 };
export const NUMBER_CELL = { x: 2172, y: 1550, w: 186, h: 66 };

type Seg = [number, number, number, number];

/** S3A partitions in the simulation lab suite (approximate centre lines of the drawn walls). */
export const S3A: Seg[] = [
  [964, 936, 1250, 936],
  [1250, 936, 1303, 988],
  [1303, 988, 1303, 1113],
  [1117, 936, 1117, 1113],
  [1116, 795, 1116, 868],
  [1207, 795, 1207, 868],
  [1116, 868, 1297, 868],
  [1297, 795, 1297, 902],
  [1352, 902, 1470, 902],
  [1470, 795, 1470, 902],
  [1558, 818, 1558, 915],
  [1395, 993, 1722, 993],
  [1395, 993, 1395, 1113],
  [1454, 993, 1454, 1113],
  [964, 1113, 1722, 1113],
];

/** SF furring on the face of the existing walls at grid 3 and grid 6. */
export const FURRING: Seg[] = [
  [962, 795, 962, 1112],
  [1722, 795, 1722, 1112],
];

/** New stair enclosure partitions at Stair 02 (west) and Stair 01 (east). */
export const STAIRS: Seg[] = [
  [431, 1029, 431, 1119],
  [1784, 1208, 1784, 1293],
];

/** Door tags counted in the new work area (11). */
export const DOOR_TAGS: [number, number][] = [
  [1117, 902],
  [1182, 867],
  [1228, 867],
  [1322, 905],
  [1488, 915],
  [1557, 970],
  [1427, 996],
  [1362, 1113],
  [1141, 1124],
  [1097, 1124],
  [1063, 1314],
];
