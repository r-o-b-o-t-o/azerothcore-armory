import * as fs from "fs";
import * as path from "path";

interface IDbcHeader {
	recordCount: number;
	fieldCount: number;
	recordSize: number;
	stringBlockSize: number;
}

const WOW_LOCALE_MAP: { [wowCode: string]: { wowCode: string; code: string; name: string; dbcIndex: number } } = {
	enus: { wowCode: "enus", code: "en", name: "English", dbcIndex: 0 },
	engb: { wowCode: "engb", code: "en", name: "English", dbcIndex: 0 },
	kokr: { wowCode: "kokr", code: "ko", name: "한국어", dbcIndex: 1 },
	frfr: { wowCode: "frfr", code: "fr", name: "Français", dbcIndex: 2 },
	dede: { wowCode: "dede", code: "de", name: "Deutsch", dbcIndex: 3 },
	zhcn: { wowCode: "zhcn", code: "zh-cn", name: "简体中文", dbcIndex: 4 },
	zhtw: { wowCode: "zhtw", code: "zh-tw", name: "繁體中文", dbcIndex: 5 },
	eses: { wowCode: "eses", code: "es", name: "Español", dbcIndex: 6 },
	esmx: { wowCode: "esmx", code: "es-mx", name: "Español (MX)", dbcIndex: 7 },
	ruru: { wowCode: "ruru", code: "ru", name: "Русский", dbcIndex: 8 },
};

const CLASS_KEYS: { [id: number]: string } = {
	1: "Warrior",
	2: "Paladin",
	3: "Hunter",
	4: "Rogue",
	5: "Priest",
	6: "Death Knight",
	7: "Shaman",
	8: "Mage",
	9: "Warlock",
	11: "Druid",
};

const RACE_KEYS: { [id: number]: string } = {
	1: "Human",
	2: "Orc",
	3: "Dwarf",
	4: "Night Elf",
	5: "Undead",
	6: "Tauren",
	7: "Gnome",
	8: "Troll",
	10: "Blood Elf",
	11: "Draenei",
};

function readDbc(filePath: string): { header: IDbcHeader; data: Buffer; strings: Buffer } {
	const buf = fs.readFileSync(filePath);
	if (buf.toString("ascii", 0, 4) !== "WDBC") {
		throw new Error(`Invalid DBC file: ${filePath}`);
	}
	const header: IDbcHeader = {
		recordCount: buf.readUInt32LE(4),
		fieldCount: buf.readUInt32LE(8),
		recordSize: buf.readUInt32LE(12),
		stringBlockSize: buf.readUInt32LE(16),
	};
	const dataEnd = 20 + header.recordCount * header.recordSize;
	return {
		header,
		data: buf.subarray(20, dataEnd),
		strings: buf.subarray(dataEnd, dataEnd + header.stringBlockSize),
	};
}

function readDbcString(strings: Buffer, offset: number): string {
	if (offset <= 0 || offset >= strings.length) return "";
	const end = strings.indexOf(0, offset);
	return strings.toString("utf8", offset, end === -1 ? strings.length : end);
}

function detectAvailableWowLocales(wowDir: string): string[] {
	const dataDir = fs.existsSync(path.join(wowDir, "Data")) ? path.join(wowDir, "Data") : wowDir;
	if (!fs.existsSync(dataDir)) return [];
	const found: string[] = [];
	for (const entry of fs.readdirSync(dataDir)) {
		const full = path.join(dataDir, entry);
		if (!fs.statSync(full).isDirectory()) continue;
		const key = entry.toLowerCase();
		if (WOW_LOCALE_MAP[key] && fs.readdirSync(full).some((f) => f.toLowerCase().endsWith(".mpq"))) {
			found.push(key);
		}
	}
	return found.sort();
}

function findDbcFile(dir: string, canonicalName: string): string | null {
	if (!dir || !fs.existsSync(dir)) return null;
	const lower = canonicalName.toLowerCase();
	for (const entry of fs.readdirSync(dir)) {
		if (entry.toLowerCase() === lower) return path.join(dir, entry);
	}
	return null;
}

function resolveDbcDir(baseDbcDir: string, wowLocaleCode: string): string {
	if (!baseDbcDir) return "";
	for (const sub of [
		path.join(baseDbcDir, wowLocaleCode, "dbfilesclient"),
		path.join(baseDbcDir, wowLocaleCode, "DBFilesClient"),
		path.join(baseDbcDir, wowLocaleCode),
	]) {
		if (fs.existsSync(sub)) return sub;
	}
	return baseDbcDir;
}

function extractNamesFromDbc(
	dbcPath: string,
	keyMap: { [id: number]: string },
	nameFieldOffset: number,
	localeIdx: number,
): { [key: string]: string } {
	const { header, data, strings } = readDbc(dbcPath);
	const out: { [key: string]: string } = {};
	for (let i = 0; i < header.recordCount; ++i) {
		const base = i * header.recordSize;
		const id = data.readUInt32LE(base);
		const canonical = keyMap[id];
		if (!canonical) continue;
		const val = readDbcString(strings, data.readUInt32LE(base + (nameFieldOffset + localeIdx) * 4));
		if (val && (localeIdx === 0 || val !== canonical)) out[canonical] = val;
	}
	return out;
}
function main(): void {
	const args = process.argv.slice(2);
	let wowDir = "";
	let dbcDir = "";
	let selectedArg = "";
	let outDirArg = "";
	let listOnly = false;

	for (let i = 0; i < args.length; ++i) {
		if (args[i] === "--wow-dir" && args[i + 1]) wowDir = args[++i];
		else if (args[i] === "--dbc-dir" && args[i + 1]) dbcDir = args[++i];
		else if (args[i] === "--locales" && args[i + 1]) selectedArg = args[++i];
		else if (args[i] === "--out-dir" && args[i + 1]) outDirArg = args[++i];
		else if (args[i] === "--list") listOnly = true;
	}

	if (!wowDir && !dbcDir) {
		console.error("Usage: npm run extractlocales -- [--wow-dir <path>] [--dbc-dir <path>] [--locales de,fr] [--list]");
		process.exit(1);
	}

	const detectedWow = wowDir ? detectAvailableWowLocales(wowDir) : [];
	if (wowDir) {
		console.log(`Detected WoW MPQ locales: ${detectedWow.length ? detectedWow.join(", ") : "none"}`);
	}
	if (listOnly) return;

	let requested = detectedWow.map((w) => WOW_LOCALE_MAP[w].code);
	if (selectedArg) {
		requested = selectedArg
			.split(",")
			.map((v) => v.trim().toLowerCase())
			.filter(Boolean);
	}
	const seenCodes = new Set<string>();
	const targets = Object.values(WOW_LOCALE_MAP).filter((entry) => {
		if (seenCodes.has(entry.code)) return false;
		seenCodes.add(entry.code);
		if (requested.length === 0 || requested.includes(entry.code)) return true;
		return detectedWow.some((w) => WOW_LOCALE_MAP[w].code === entry.code && requested.includes(w));
	});
	const localesDir = outDirArg ? path.resolve(outDirArg) : path.join(process.cwd(), "static", "locales");
	fs.mkdirSync(localesDir, { recursive: true });
	const builtinLocalesDir = path.join(process.cwd(), "static", "locales");
	const enTemplate = JSON.parse(fs.readFileSync(path.join(builtinLocalesDir, "en.json"), "utf8"));

	for (const target of targets) {
		const outFile = path.join(localesDir, `${target.code}.json`);
		const existing = fs.existsSync(outFile) ? JSON.parse(fs.readFileSync(outFile, "utf8")) : JSON.parse(JSON.stringify(enTemplate));
		existing.languageName = target.name;
		if (dbcDir) {
			const targetDbcDir = resolveDbcDir(dbcDir, target.wowCode);
			const classesDbc = findDbcFile(targetDbcDir, "ChrClasses.dbc");
			const racesDbc = findDbcFile(targetDbcDir, "ChrRaces.dbc");
			const talentTabDbc = findDbcFile(targetDbcDir, "TalentTab.dbc");
			const achCatDbc = findDbcFile(targetDbcDir, "Achievement_Category.dbc");
			const achDbc = findDbcFile(targetDbcDir, "Achievement.dbc");
			const skillLineDbc = findDbcFile(targetDbcDir, "SkillLine.dbc");
			const spellDbc = findDbcFile(targetDbcDir, "Spell.dbc");
			if (classesDbc) existing.classes = { ...existing.classes, ...extractNamesFromDbc(classesDbc, CLASS_KEYS, 4, target.dbcIndex) };
			if (racesDbc) existing.races = { ...existing.races, ...extractNamesFromDbc(racesDbc, RACE_KEYS, 14, target.dbcIndex) };
			if (talentTabDbc) {
				const { header, data, strings } = readDbc(talentTabDbc);
				existing.talentTabs = existing.talentTabs || {};
				for (let i = 0; i < header.recordCount; ++i) {
					const base = i * header.recordSize;
					const enName = readDbcString(strings, data.readUInt32LE(base + 4));
					const locName = readDbcString(strings, data.readUInt32LE(base + (1 + target.dbcIndex) * 4));
					if (enName && locName && (target.code === "en" || locName !== enName || !existing.talentTabs[enName]))
						existing.talentTabs[enName] = locName;
				}
			}
			if (achCatDbc) {
				const { header, data, strings } = readDbc(achCatDbc);
				existing.achievementCategories = existing.achievementCategories || {};
				for (let i = 0; i < header.recordCount; ++i) {
					const base = i * header.recordSize;
					const enName = readDbcString(strings, data.readUInt32LE(base + 8));
					const locName = readDbcString(strings, data.readUInt32LE(base + (2 + target.dbcIndex) * 4));
					if (enName && locName && (target.code === "en" || locName !== enName || !existing.achievementCategories[enName]))
						existing.achievementCategories[enName] = locName;
				}
			}
			if (skillLineDbc) {
				const { header, data, strings } = readDbc(skillLineDbc);
				existing.skills = existing.skills || {};
				for (let i = 0; i < header.recordCount; ++i) {
					const base = i * header.recordSize;
					const id = data.readUInt32LE(base);
					const enName = readDbcString(strings, data.readUInt32LE(base + 12));
					const locName = readDbcString(strings, data.readUInt32LE(base + (3 + target.dbcIndex) * 4));
					if (id > 0 && locName && (target.code === "en" || locName !== enName || !existing.skills[id]))
						existing.skills[id] = locName;
				}
			}
			if (spellDbc && target.code !== "en") {
				const abilityCsv = path.join(process.cwd(), "data", "SkillLineAbility_3.3.5_12340.csv");
				const recipeSpellIds = new Set<number>();
				if (fs.existsSync(abilityCsv)) {
					const lines = fs.readFileSync(abilityCsv, "utf8").split(/\r?\n/);
					for (let i = 1; i < lines.length; ++i) {
						if (!lines[i]) continue;
						const spellId = Number(lines[i].split(",")[2]);
						if (spellId > 0) recipeSpellIds.add(spellId);
					}
				}
				const recOutFile = path.join(localesDir, `recipes-${target.code}.json`);
				const recMap: { [id: number]: string } = fs.existsSync(recOutFile) ? JSON.parse(fs.readFileSync(recOutFile, "utf8")) : {};
				const { header, data, strings } = readDbc(spellDbc);
				for (let i = 0; i < header.recordCount; ++i) {
					const base = i * header.recordSize;
					const id = data.readUInt32LE(base);
					if (recipeSpellIds.size > 0 && !recipeSpellIds.has(id)) continue;
					const enName = readDbcString(strings, data.readUInt32LE(base + 136 * 4));
					const locName = readDbcString(strings, data.readUInt32LE(base + (136 + target.dbcIndex) * 4));
					if (locName && (locName !== enName || !recMap[id])) recMap[id] = locName;
				}
				fs.writeFileSync(recOutFile, JSON.stringify(recMap) + "\n", "utf8");
				console.log(`Generated recipe translations: static/locales/recipes-${target.code}.json`);
			}
			if (achDbc && target.code !== "en") {
				const achOutFile = path.join(localesDir, `achievements-${target.code}.json`);
				const achMap: { [id: number]: [string, string] } = fs.existsSync(achOutFile) ? JSON.parse(fs.readFileSync(achOutFile, "utf8")) : {};
				const { header, data, strings } = readDbc(achDbc);
				for (let i = 0; i < header.recordCount; ++i) {
					const base = i * header.recordSize;
					const id = data.readUInt32LE(base);
					const enTitle = readDbcString(strings, data.readUInt32LE(base + 16));
					const locTitle = readDbcString(strings, data.readUInt32LE(base + (4 + target.dbcIndex) * 4));
					const locDesc = readDbcString(strings, data.readUInt32LE(base + (21 + target.dbcIndex) * 4));
					if (locTitle && (locTitle !== enTitle || !achMap[id])) achMap[id] = [locTitle, locDesc];
				}
				fs.writeFileSync(achOutFile, JSON.stringify(achMap) + "\n", "utf8");
				console.log(`Generated achievement translations: static/locales/achievements-${target.code}.json`);
			}
		}
		fs.writeFileSync(outFile, JSON.stringify(existing, null, "\t") + "\n", "utf8");
		console.log(`Generated locale file: static/locales/${target.code}.json`);
	}
}

main();
