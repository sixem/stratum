// Regenerate src/assets/THIRD-PARTY-NOTICES.txt, shown under About → Third-party notices.
// Edit scripts/notices/header.txt for fonts and icons. This script adds the Rust crates linked
// into the Windows build and the npm packages bundled into the frontend, then prints each
// license text once. Usage: node scripts/generate-code-notices.mjs
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const projectDir = fileURLToPath(new URL("..", import.meta.url));
const noticesDir = join(projectDir, "scripts", "notices");
const outputPath = join(projectDir, "src", "assets", "THIRD-PARTY-NOTICES.txt");
const RUST_TARGET = "x86_64-pc-windows-msvc";

// Prefer the shortest notice when a package offers a choice of licenses.
const PREFERENCE = ["MIT", "ISC", "Zlib", "BSD-2-Clause", "BSD-3-Clause", "0BSD", "MIT-0", "Unlicense", "CC0-1.0", "BSL-1.0", "Apache-2.0", "Unicode-3.0", "MPL-2.0"];
// The terms are standard, so the full text is printed once and each package lists its copyright lines.
const SHARED_TEXT = new Set(["MIT", "ISC", "Unicode-3.0", "Apache-2.0", "MPL-2.0", "BSL-1.0", "OFL-1.1", "CC-BY-4.0"]);
// Package files for these must match the shared text, or they are printed as written.
const CHECKED_TEXT = new Set(["MIT", "ISC", "Unicode-3.0"]);
const LICENSE_NAMES = {
  "MIT": "MIT License",
  "ISC": "ISC License",
  "Apache-2.0": "Apache License 2.0",
  "MPL-2.0": "Mozilla Public License 2.0",
  "BSL-1.0": "Boost Software License 1.0",
  "Unicode-3.0": "Unicode License v3",
  "OFL-1.1": "SIL Open Font License 1.1",
  "CC-BY-4.0": "Creative Commons Attribution 4.0 International",
};
const CC0_NOTE = "CC0-1.0\n-------\nDedicated to the public domain under CC0 1.0 Universal.\nhttps://creativecommons.org/publicdomain/zero/1.0/";

function run(command, args, cwd) {
  return execFileSync([command, ...args].join(" "), { cwd, encoding: "utf8", maxBuffer: 256 * 1024 * 1024, shell: true });
}

function readText(path) {
  return readFileSync(path, "utf8").replace(/^﻿/, "").replace(/\r\n?/g, "\n").trim();
}

// Expand an SPDX expression into the license sets that each satisfy it.
function alternatives(expression) {
  const tokens = expression.replaceAll("/", " OR ").match(/\(|\)|[^\s()]+/g) ?? [];
  let index = 0;
  function primary() {
    const token = tokens[index++];
    if (token !== "(") return [[token.replace(/\+$/, "")]];
    const value = anyOf();
    index++;
    return value;
  }
  function allOf() {
    let value = primary();
    while (tokens[index] === "AND") {
      index++;
      const right = primary();
      value = value.flatMap((left) => right.map((option) => [...left, ...option]));
    }
    return value;
  }
  function anyOf() {
    const value = allOf();
    while (tokens[index] === "OR") {
      index++;
      value.push(...allOf());
    }
    return value;
  }
  return anyOf();
}

function rank(id) {
  const position = PREFERENCE.indexOf(id);
  return position === -1 ? PREFERENCE.length : position;
}

// Pick the cheapest choice whose license files the package actually ships.
function chooseLicenses(options, files) {
  const shipped = new Set(files.flatMap((file) => [...file.ids]));
  const cost = (option) => option.reduce((total, id) => total + rank(id) + 1 + (shipped.has(id) || SHARED_TEXT.has(id) ? 0 : 100), 0);
  return [...options].sort((a, b) => cost(a) - cost(b))[0];
}

// Dual-licensed packages often put every option in one file. Keep only the chosen license's part,
// unless the rest holds a license that is not one of the package's own options.
const SEGMENTS = {
  "MIT": /Permission is hereby granted, free of charge[\s\S]*?DEALINGS\s+IN\s+THE\s+SOFTWARE\.?/i,
  "ISC": /Permission to use, copy, modify, and\/or distribute[\s\S]*?PERFORMANCE\s+OF\s+THIS\s+SOFTWARE\.?/i,
};

function chosenPart(text, id, otherOptions) {
  const pattern = SEGMENTS[id];
  const match = pattern && text.match(pattern);
  if (!match) return text;
  const rest = text.slice(0, match.index) + text.slice(match.index + match[0].length);
  const restIds = [...classify(rest)];
  if (!restIds.length || !restIds.every((other) => otherOptions.has(other))) return text;
  const before = text.slice(0, match.index).trimEnd().split("\n");
  const copyright = [];
  while (before.length && (COPYRIGHT_LINE.test(before.at(-1)) || !before.at(-1).trim())) copyright.unshift(before.pop());
  return `${copyright.join("\n")}\n\n${match[0]}`.trim();
}

function classify(rawText) {
  const text = rawText.replace(/\s+/g, " ");
  const found = new Set();
  if (/Apache License/i.test(text) && /Version 2\.0/.test(text)) found.add("Apache-2.0");
  if (/Permission is hereby granted, free of charge/i.test(text)) found.add(/subject to the following conditions/i.test(text) ? "MIT" : "MIT-0");
  if (/Permission to use, copy, modify, and\/or distribute/i.test(text)) found.add(/provided that the above\s+copyright notice/i.test(text) ? "ISC" : "0BSD");
  if (/Redistribution and use in source and binary forms/i.test(text)) found.add(/endorse or promote/i.test(text) ? "BSD-3-Clause" : "BSD-2-Clause");
  if (/This software is provided ['‘]as-is['’]/i.test(text)) found.add("Zlib");
  if (/free and unencumbered software released into the public domain/i.test(text)) found.add("Unlicense");
  if (/Boost Software License/i.test(text)) found.add("BSL-1.0");
  if (/Mozilla Public License/i.test(text)) found.add("MPL-2.0");
  if (/UNICODE LICENSE V3/i.test(text)) found.add("Unicode-3.0");
  if (/CC0 1\.0/i.test(text)) found.add("CC0-1.0");
  return found;
}

// A line that states a copyright, such as "Copyright (c) 2019 Name" or "© 2004 Name".
const COPYRIGHT_LINE = /^\s*(?:[Cc]opyright\s+(?:\([cC]\)|©|\d|[A-Z](?!otice|older|wner))|COPYRIGHT\s+(?:\([cC]\)|©|\d)|\([cC]\)\s*\d|©)/;
const HEADER_LINE = /^(?:the )?(?:mit|isc) license(?: mit)?$|^(?:mit|isc|license|all rights reserved|unicode license v3|copyright and permission notice)$/;

function words(text) {
  return text.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
}

function copyrightLines(text) {
  return text.split("\n").filter((line) => COPYRIGHT_LINE.test(line) && !/\[yyyy\]|<year>/i.test(line)).map((line) => line.trim());
}

// The license terms without copyright and title lines, for comparing against the shared text.
function termsOf(text) {
  return words(text.split("\n").filter((line) => !COPYRIGHT_LINE.test(line) && !HEADER_LINE.test(words(line))).join("\n"));
}

const sharedTexts = new Map(
  readdirSync(join(noticesDir, "licenses")).map((name) => [name.replace(/\.txt$/, ""), readText(join(noticesDir, "licenses", name))]),
);
const sharedTerms = new Map([...sharedTexts].map(([id, text]) => [id, termsOf(text)]));

function licenseFiles(dir) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((name) => /^(licen[sc]e|copying|notice|unlicense|copyright)/i.test(name))
    .filter((name) => statSync(join(dir, name)).isFile())
    .map((name) => ({ name, text: readText(join(dir, name)) }));
}

function rustPackages() {
  const metadata = JSON.parse(run("cargo", ["metadata", "--format-version", "1", "--filter-platform", RUST_TARGET, "--locked"], join(projectDir, "src-tauri")));
  const packages = new Map(metadata.packages.map((pkg) => [pkg.id, pkg]));
  const nodes = new Map(metadata.resolve.nodes.map((node) => [node.id, node]));
  const members = new Set(metadata.workspace_members);
  const isProcMacro = (id) => packages.get(id).targets.some((target) => target.kind.includes("proc-macro"));
  const seen = new Set();
  const stack = [...members];
  while (stack.length) {
    const id = stack.pop();
    // Proc macros and build scripts only run while compiling, so their code is not shipped.
    if (seen.has(id) || isProcMacro(id)) continue;
    seen.add(id);
    for (const dep of nodes.get(id).deps) {
      if (dep.dep_kinds.some((kind) => kind.kind === null)) stack.push(dep.pkg);
    }
  }
  return [...seen].filter((id) => !members.has(id)).map((id) => {
    const pkg = packages.get(id);
    const authors = (pkg.authors ?? []).map((author) => author.replace(/\s*<[^>]*>/, ""));
    return { name: pkg.name, version: pkg.version, license: pkg.license ?? "", dir: dirname(pkg.manifest_path), authors };
  });
}

function npmPackages() {
  const report = JSON.parse(run("pnpm", ["licenses", "list", "--prod", "--json"], projectDir));
  return Object.values(report).flat().flatMap((pkg) =>
    pkg.versions.map((version, index) => ({
      name: pkg.name,
      version,
      license: pkg.license,
      dir: pkg.paths[index] ?? pkg.paths[0],
      authors: pkg.author ? [pkg.author.replace(/\s*<[^>]*>/, "")] : [],
    })),
  );
}

const usedLicenses = new Set();
const verbatim = new Map();
const problems = [];

function addVerbatim(label, text) {
  const key = words(text);
  if (!verbatim.has(key)) verbatim.set(key, { text, labels: new Set() });
  verbatim.get(key).labels.add(label);
}

// Sort each package under the license it is used under, with the copyright lines it ships.
function describe(packages) {
  const byLicense = new Map();
  for (const pkg of packages) {
    const label = `${pkg.name} ${pkg.version}`;
    const files = licenseFiles(pkg.dir).map((file) => ({ ...file, ids: classify(file.text), extra: /^notice|third.?party/i.test(file.name) }));
    const options = alternatives(pkg.license);
    const chosen = chooseLicenses(options, files);
    const otherOptions = new Set(options.flat().filter((id) => !chosen.includes(id)));
    for (const id of chosen) {
      const matches = files.filter((file) => !file.extra && file.ids.has(id)).map((file) => chosenPart(file.text, id, otherOptions));
      const copyright = new Set();
      let shared = SHARED_TEXT.has(id) || id === "CC0-1.0";
      for (const text of matches) {
        if (!shared || (CHECKED_TEXT.has(id) && termsOf(text) !== sharedTerms.get(id))) {
          addVerbatim(label, text);
          shared = false;
        }
        copyrightLines(text).forEach((line) => copyright.add(line));
      }
      if (!matches.length) {
        if (!SHARED_TEXT.has(id) && id !== "CC0-1.0") problems.push(`${label}: no ${id} license file found`);
        else if (CHECKED_TEXT.has(id)) problems.push(`${label}: no ${id} license file; listed with its authors`);
      }
      if (shared) usedLicenses.add(id);
      // Packages printed under Other notices already show their copyright lines there.
      const authors = !copyright.size && pkg.authors.length ? [`Authors: ${pkg.authors.join(", ")}`] : [];
      const group = shared ? id : `${id} (license text under Other notices)`;
      if (!byLicense.has(group)) byLicense.set(group, []);
      byLicense.get(group).push({ label, lines: shared ? [...copyright, ...authors] : [] });
    }
    // Apache NOTICE files and bundled third-party license files travel with the package.
    for (const file of files) {
      if (file.extra) addVerbatim(label, file.text);
    }
  }
  return byLicense;
}

function renderPackages(title, byLicense) {
  const groups = [...byLicense].sort(([a], [b]) => rank(a.split(" ")[0]) - rank(b.split(" ")[0]) || a.localeCompare(b));
  const body = groups.map(([id, entries]) => {
    const lines = entries
      .sort((a, b) => a.label.localeCompare(b.label))
      .map(({ label, lines: details }) => [label, ...details.map((line) => `  ${line}`)].join("\n"));
    return `License: ${id}\n${lines.join("\n")}`;
  });
  return `${title}\n${"-".repeat(title.length)}\n${body.join("\n\n")}`;
}

const header = readText(join(noticesDir, "header.txt"));
for (const match of header.matchAll(/^License: (.+)$/gm)) {
  for (const id of sharedTexts.keys()) if (match[1].includes(id)) usedLicenses.add(id);
}

const npm = npmPackages();
const rust = rustPackages();
const npmSection = renderPackages(`Frontend packages (${npm.length})`, describe(npm));
const rustSection = renderPackages(`Rust crates (${rust.length})`, describe(rust));

const otherNotices = [...verbatim.values()]
  .sort((a, b) => [...a.labels][0].localeCompare([...b.labels][0]))
  .map(({ text, labels }) => `For ${[...labels].sort().join(", ")}:\n\n${text}`);

const licenseTexts = [...usedLicenses]
  .sort((a, b) => rank(a) - rank(b) || a.localeCompare(b))
  .map((id) => {
    if (id === "CC0-1.0") return CC0_NOTE;
    const title = `${LICENSE_NAMES[id] ?? id} (${id})`;
    return `${title}\n${"-".repeat(title.length)}\n${sharedTexts.get(id)}`;
  });

const output = [
  header,
  "",
  "Code libraries\n==============",
  "These libraries are built into Stratum. Where a library offers a choice of",
  "licenses, Stratum uses it under the license shown.",
  "",
  npmSection,
  "",
  rustSection,
  "",
  "Other notices\n=============",
  "License files that differ from the standard texts below, and NOTICE files",
  "that their authors ask to be included, as written.",
  "",
  otherNotices.join("\n\n- - -\n\n"),
  "",
  "License texts\n=============",
  "",
  licenseTexts.join("\n\n"),
].join("\n");

writeFileSync(outputPath, `${output}\n`);
console.log(`Wrote ${npm.length} frontend packages and ${rust.length} Rust crates to ${outputPath}`);
for (const problem of problems) console.warn(`warning: ${problem}`);
