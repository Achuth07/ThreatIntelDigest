/**
 * The ransomware groups hub (WHA-20): which threat actors count as ransomware groups, and the shape of the
 * data the page, the API and the server-rendered copy share.
 *
 * The rule is explicit so it can be checked: an actor is listed when MITRE ATT&CK links it to at least one
 * family in RANSOMWARE_FAMILY_IDS. Those are ATT&CK software entries that MITRE itself describes as ransomware.
 * Loaders, infostealers, wipers and tools that only appear in ransomware attacks (Bumblebee, QakBot, Rclone,
 * KillDisk, WhisperGate) are left out on purpose, otherwise espionage groups would be listed too.
 *
 * Keep this file free of React and browser APIs, the server uses it too.
 */

/**
 * ATT&CK software IDs of ransomware families. Checked against the ATT&CK descriptions on 2026-12-12, and again
 * against ATT&CK v20.1 (released 2026-10-13) on 2026-12-19 (WHA-99): every software entry MITRE describes as
 * ransomware is listed, except three left out on purpose: S1133 Apostle (a wiper later reused as ransomware; its
 * group Agrius is already listed through Moneybird), S1178 ShrinkLocker (not labelled ransomware by MITRE) and
 * S0524 AndroidOS/MalLocker.B (mobile, linked to no group).
 */
export const RANSOMWARE_FAMILY_IDS: string[] = [
  'S1129', // Akira
  'S1194', // Akira _v2
  'S1191', // Megazord (Akira variant)
  'S0640', // Avaddon
  'S1053', // AvosLocker
  'S0638', // Babuk
  'S0606', // Bad Rabbit
  'S0570', // BitPaymer
  'S1070', // Black Basta
  'S1180', // BlackByte
  'S1181', // BlackByte 2.0
  'S1068', // BlackCat
  'S1096', // Cheerscrypt
  'S0611', // Clop
  'S0575', // Conti
  'S0625', // Cuba
  'S0616', // DEATHRANSOM
  'S0659', // Diavol
  'S0605', // EKANS
  'S0554', // Egregor
  'S1247', // Embargo
  'S0618', // FIVEHANDS
  'S0617', // HELLOKITTY
  'S1139', // INC Ransomware
  'S0389', // JCry
  'S1199', // LockBit 2.0
  'S1202', // LockBit 3.0
  'S0372', // LockerGoga
  'S0449', // Maze
  'S1244', // Medusa Ransomware
  'S0576', // MegaCortex
  'S1137', // Moneybird
  'S0457', // Netwalker
  'S0556', // Pay2Key
  'S1162', // Playcrypt
  'S1058', // Prestige
  'S0654', // ProLock
  'S0583', // Pysa
  'S1242', // Qilin
  'S0496', // REvil
  'S1150', // ROADSWEEP
  'S0481', // Ragnar Locker
  'S1212', // RansomHub
  'S0400', // RobbinHood
  'S1073', // Royal
  'S0446', // Ryuk
  'S0370', // SamSam
  'S0639', // Seth-Locker
  'S0242', // SynAck
  'S9051', // The Gentlemen Ransomware
  'S0366', // WannaCry
  'S0612', // WastedLocker
];

/**
 * Groups that MITRE ties to a state, or that public reporting links to one. Their ransomware or ransomware-like
 * malware was not necessarily meant for profit, so they are shown apart from the criminal groups.
 */
export const STATE_LINKED_SLUGS: string[] = ['lazarus-group', 'sandworm-team', 'fox-kitten', 'moonstone-sleet', 'agrius'];

export interface RansomwareGroupRow {
  id: string;
  slug: string | null;
  name: string;
  aliases: string[];
  /** ATT&CK names of the ransomware families linked to the group. */
  families: string[];
  /** Vulnerabilities linked to the group, and how many of them CISA lists as exploited. */
  cveCount: number;
  kevCount: number;
  /** Short line from the written profile or the group's own ATT&CK data. */
  snippet: string;
}

export interface RansomwareKevStats {
  total: number;
  /** KEV entries CISA marks as used in ransomware campaigns. */
  known: number;
  topVendors: { vendor: string; count: number }[];
}

export interface RansomwareHub {
  groups: RansomwareGroupRow[];
  stateLinked: RansomwareGroupRow[];
  kev: RansomwareKevStats;
  /** Most recent ATT&CK update of any listed group. */
  latest: string | null;
}
