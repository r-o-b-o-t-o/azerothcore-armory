import * as express from "express";
import { RowDataPacket } from "mysql2/promise";

import { Armory } from "../Armory";
import { IRealmConfig } from "../Config";
import { IEmblem, Utils } from "../Utils";
import { IAchievement as IAchievementDbc } from "../data/DbcReader";
import { getRecipeDifficulty, IRecipe, RecipeDifficulty, RecipeDifficultyLabels } from "../data/Professions";

interface ICharacterData {
	guid: number;
	name: string;
	race: number;
	class: number;
	gender: number;
	level: number;
	skin: number;
	face: number;
	hairStyle: number;
	hairColor: number;
	facialStyle: number;
	playerFlags: number;
	online: number;
	guild: string;
}

interface IEquipmentData {
	slot: number;
	itemEntry: number;
	flags: number;
	enchantments: string | number[];
	randomPropertyId: number;
	classId: number;
	subclassId: number;
	quality: number;
	transmog?: number;
	icon?: number;
	gems?: number[];
}

interface ICustomizationOption {
	optionId: number;
	choiceId: number;
}

interface IMount {
	creatureDisplayId: number;
	spell: number;
	icon: string;
}

interface IAchievement {
	id: number;
	category: number;
	title: string;
	description: string;
	points: number;
	icon: string;
}

interface ICharacterSkill {
	id: number;
	spellId: number | null;
	name: string;
	icon: string;
	value: number;
	max: number;
	learned: boolean;
}

interface ICharacterProfession extends ICharacterSkill {
	specializations: { spellId: number; name: string; icon: string }[];
	isPrimary: boolean;
	learnedCount: number;
	recipes: (IRecipe & { learned: boolean; difficulty: RecipeDifficulty; difficultyLabel: string })[];
}

interface IArenaTeam {
	id: number;
	name: string;
	type: number;
	rating: number;
	seasonWins: number;
	seasonGames: number;
	background: number;
	emblemStyle: number;
	emblemColor: number;
	borderStyle: number;
	borderColor: number;
	emblem?: IEmblem;
}

const ItemClassGem = 3;
const SpellMechanicMounted = 21;
const RaceDisplayName = {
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
const ClassDisplayName = {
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

export class CharacterController {
	private armory: Armory;
	private itemInventoryTypes: { [key: number]: number };
	private itemIcons: { [key: number]: number };
	private gemItems: { [key: number]: boolean };
	private enchantSrcItems: { [key: number]: number };
	private itemSocketBonuses: { [key: number]: number };
	private mountSpells: number[];
	private mountBySpellId: { [key: number]: IMount };
	private achievementById: { [key: number]: IAchievementDbc };

	public constructor(armory: Armory) {
		this.armory = armory;
	}

	public async load(): Promise<void> {
		this.itemInventoryTypes = {};
		const itemsRetail = await this.armory.dbc.itemRetail().toArray();
		for await (const item of this.armory.dbc.item()) {
			const retailItem = itemsRetail.find((row) => row.id === item.id);
			if (retailItem !== undefined) {
				this.itemInventoryTypes[item.id] = retailItem.inventoryType;
			}
		}

		this.itemIcons = {};
		const itemIconsByDisplayInfoId: { [key: number]: number } = {};
		for await (const row of this.armory.dbc.itemDisplayInfo()) {
			itemIconsByDisplayInfoId[row.id] = row.inventoryIcon0;
		}
		for await (const item of this.armory.dbc.item()) {
			const icon = itemIconsByDisplayInfoId[item.displayInfoId];
			if (icon !== undefined) {
				this.itemIcons[item.id] = icon;
			}
		}

		this.gemItems = {};
		for await (const row of this.armory.dbc.item().filter((item) => item.classId === ItemClassGem)) {
			this.gemItems[row.id] = true;
		}

		this.enchantSrcItems = {};
		for await (const row of this.armory.dbc.spellItemEnchantment()) {
			this.enchantSrcItems[row.id] = row.srcItemId;
		}

		this.itemSocketBonuses = {};
		const [rows] = await this.armory.worldDb.query({
			sql: "SELECT entry, socketBonus FROM item_template WHERE socketBonus <> 0",
			timeout: this.armory.config.dbQueryTimeout,
		});
		for (const row of rows as RowDataPacket[]) {
			this.itemSocketBonuses[row.entry] = row.socketBonus;
		}

		const mountSpells = await this.armory.dbc
			.spell()
			.filter((m) => m.mechanic === SpellMechanicMounted)
			.toArray();
		this.mountSpells = mountSpells.map((spell) => spell.id);
		this.mountBySpellId = {};
		for (const spell of mountSpells) {
			const mount = await this.armory.dbc.mount().find((m) => m.sourceSpellId === spell.id);
			const icon = await this.armory.dbc.spellIcon().find((icon) => icon.id === spell.spellIconId);
			if (mount !== undefined) {
				const display = await this.armory.dbc.mountDisplay().find((d) => d.mountId === mount.id);
				if (display !== undefined) {
					this.mountBySpellId[spell.id] = {
						creatureDisplayId: display.creatureDisplayInfoId,
						spell: spell.id,
						icon: this.processSpellIconTexture(icon?.textureFilename ?? ""),
					};
				}
			}
		}

		this.achievementById = {};
		for await (const achievement of this.armory.dbc.achievement()) {
			this.achievementById[achievement.id] = achievement;
		}

		await this.armory.professions.load();
	}

	public async character(req: express.Request, res: express.Response, next: express.NextFunction): Promise<void> {
		const realmName = req.params.realm;
		const charName = req.params.name;

		const realm = this.armory.getRealm(realmName);
		if (realm === undefined) {
			// Could not find realm
			return next(404);
		}

		const charData = await this.getCharacterData(realm, charName);
		if (charData === null) {
			// Could not find character
			return next(404);
		}

		const equipmentData = await this.getEquipmentData(realmName, charData.guid);
		const customization = this.getCustomizationOptions(charData);
		const equipment = equipmentData.map((row) => {
			row.icon = this.itemIcons[row.itemEntry];
			row.gems = this.getGemsFromEnchantments(row.enchantments as string);
			row.enchantments = this.filterEnchantments(row.itemEntry, row.enchantments as string);
			return row;
		});
		const mounts = await this.getMounts(realmName, charData.guid);
		const transmogs: number[][] = this.armory.config.transmogModule ? [] : undefined;
		const characterModelItems = await this.getModelViewerItems(equipmentData, charData.class, transmogs);

		res.render("character.hbs", {
			title: `Armory - ${charData.name}`,
			...this.makeSharedDataObject(realm, charData),
			contentPath: this.armory.config.useZamCdn ? "https://wow.zamimg.com/modelviewer/live/" : this.armory.config.websiteRoot + "/data/",
			data: {
				race: charData.race,
				gender: charData.gender,
				class: charData.class,
				flags: charData.playerFlags,
				characterModelItems,
				characterModelTransmogs: transmogs,
				customizationOptions: customization,
				equipment,
				mounts,
			},
		});

		this.armory.gc();
	}

	public async talents(req: express.Request, res: express.Response, next: express.NextFunction): Promise<void> {
		const realmName = req.params.realm;
		const charName = req.params.name;

		const realm = this.armory.getRealm(realmName);
		if (realm === undefined) {
			// Could not find realm
			return next(404);
		}

		const charData = await this.getCharacterData(realm, charName);
		if (charData === null) {
			// Could not find character
			return next(404);
		}

		res.render("character-talents.hbs", {
			title: `Armory - ${charData.name} - Talents`,
			...this.makeSharedDataObject(realm, charData),
			data: {
				talents: await this.getTalents(realm.name, charData.guid),
				trees: await this.getTalentTrees(charData.class),
				glyphs: await this.getGlyphs(realm.name, charData.guid),
			},
		});
	}

	public async achievements(req: express.Request, res: express.Response, next: express.NextFunction): Promise<void> {
		const realmName = req.params.realm;
		const charName = req.params.name;

		const realm = this.armory.getRealm(realmName);
		if (realm === undefined) {
			// Could not find realm
			return next(404);
		}

		const charData = await this.getCharacterData(realm, charName);
		if (charData === null) {
			// Could not find character
			return next(404);
		}

		res.render("character-achievements.hbs", {
			title: `Armory - ${charData.name} - Achievements`,
			...this.makeSharedDataObject(realm, charData),
		});
	}

	public async achievementsData(req: express.Request, res: express.Response, next: express.NextFunction): Promise<void> {
		const realmName = req.params.realm;
		const character = parseInt(req.params.character) || -1;

		const realm = this.armory.getRealm(realmName);
		if (realm === undefined) {
			// Could not find realm
			return next(404);
		}

		const charData = await this.getCharacterData(realm, character);
		if (charData === null) {
			// Could not find character
			return next(404);
		}

		res.json({
			categories: await this.armory.dbc.achievementCategory().toArray(),
			...(await this.getAchievements(realm.name, charData)),
		});
	}

	public async pvp(req: express.Request, res: express.Response, next: express.NextFunction): Promise<void> {
		const realmName = req.params.realm;
		const charName = req.params.name;

		const realm = this.armory.getRealm(realmName);
		if (realm === undefined) {
			// Could not find realm
			return next(404);
		}

		const charData = await this.getCharacterData(realm, charName);
		if (charData === null) {
			// Could not find character
			return next(404);
		}

		res.render("character-pvp.hbs", {
			title: `Armory - ${charData.name} - PvP`,
			realm: realm.name,
			...this.makeSharedDataObject(realm, charData),
			faction: Utils.getFactionFromRaceId(charData.race),
			kills: await this.getPvpKills(realm.name, charData.guid),
			arenaTeams: await this.getArenaTeams(realm.name, charData.guid),
		});
	}

	public async professions(req: express.Request, res: express.Response, next: express.NextFunction): Promise<void> {
		const realmName = req.params.realm;
		const charName = req.params.name;

		const realm = this.armory.getRealm(realmName);
		if (realm === undefined) {
			// Could not find realm
			return next(404);
		}

		const charData = await this.getCharacterData(realm, charName);
		if (charData === null) {
			// Could not find character
			return next(404);
		}

		const skillData = await this.getCharacterSkillsAndProfessions(realm.name, charData);
		const recipesByProfession: { [id: number]: unknown[] } = {};
		for (const prof of skillData.professions) {
			if (prof.recipes.length > 0) {
				recipesByProfession[prof.id] = prof.recipes.map((r) => [
					r.spellId,
					r.createdItemId,
					r.name,
					r.icon,
					r.minSkillLineRank,
					r.learned ? 1 : 0,
					r.difficulty,
					r.difficultyLabel,
				]);
			}
		}
		res.render("character-professions.hbs", {
			title: `Armory - ${charData.name} - Professions`,
			...this.makeSharedDataObject(realm, charData),
			...skillData,
			recipesByProfessionJson: JSON.stringify(recipesByProfession).replace(/</g, "\\u003c"),
		});
	}

	private makeSharedDataObject(realm: IRealmConfig, charData: ICharacterData) {
		return {
			realm: realm.name,
			name: charData.name,
			guid: charData.guid,
			race: RaceDisplayName[charData.race],
			class: ClassDisplayName[charData.class],
			level: charData.level,
			online: charData.online === 1,
			guild: charData.guild,
		};
	}

	private async getCharacterData(realm: IRealmConfig, character: string | number): Promise<ICharacterData> {
		const where = typeof character === "string" ? "LOWER(`characters`.`name`) = LOWER(?)" : "`characters`.`guid` = ?";
		const [rows] = await this.armory.getCharactersDb(realm.name).query({
			sql: `
				SELECT \`characters\`.\`guid\`, \`characters\`.\`name\`, \`race\`, \`class\`, \`gender\`, \`level\`, \`skin\`, \`face\`, \`hairStyle\`, \`hairColor\`, \`facialStyle\`, \`playerFlags\`, \`online\`, \`guild\`.\`name\` AS \`guild\`
				FROM \`characters\`
				LEFT JOIN \`guild_member\` ON \`guild_member\`.\`guid\` = \`characters\`.\`guid\`
				LEFT JOIN \`guild\` ON \`guild\`.\`guildid\` = \`guild_member\`.\`guildid\`
				LEFT JOIN \`${realm.authDatabase}\`.\`account_access\` ON \`account_access\`.\`id\` = \`characters\`.\`account\` AND \`account_access\`.\`RealmID\` IN (-1, ${realm.realmId}) AND \`account_access\`.\`gmlevel\` > 0
				WHERE
					${where}
					AND (\`account_access\`.\`id\` IS NULL OR ? = 0)
			`,
			values: [character, this.armory.config.hideGameMasters ? 1 : 0],
			timeout: this.armory.config.dbQueryTimeout,
		});

		if ((rows as RowDataPacket[]).length === 0) {
			return null;
		}
		return rows[0];
	}

	private async getEquipmentData(realm: string, charGuid: number): Promise<IEquipmentData[]> {
		const transmogSelect = this.armory.config.transmogModule ? ", custom_transmogrification.FakeEntry AS transmog" : "";
		const transmogJoin = this.armory.config.transmogModule
			? "LEFT JOIN custom_transmogrification ON custom_transmogrification.GUID = item_instance.guid"
			: "";
		let [rows] = await this.armory.getCharactersDb(realm).query({
			sql: `
				SELECT
					character_inventory.slot, item_instance.itemEntry, item_instance.flags, item_instance.enchantments, item_instance.randomPropertyId
					${transmogSelect}
				FROM character_inventory
				JOIN item_instance ON item_instance.guid = character_inventory.item
				${transmogJoin}
				WHERE character_inventory.guid = ? AND character_inventory.bag = 0 AND character_inventory.slot IN (0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18)
			`,
			values: [charGuid],
			timeout: this.armory.config.dbQueryTimeout,
		});

		const data = rows as RowDataPacket[] as IEquipmentData[];
		if (data.length === 0) {
			return [];
		}

		for (const row of data) {
			const item = await this.armory.dbc.item().find((item) => item.id === row.itemEntry);
			row.classId = item.classId;
			row.subclassId = item.subclassId;
		}

		[rows] = await this.armory.worldDb.query({
			sql: "SELECT entry, quality FROM item_template WHERE entry IN (?)",
			values: [data.map((row) => row.itemEntry)],
			timeout: this.armory.config.dbQueryTimeout,
		});
		for (const row of rows as RowDataPacket[]) {
			const item = data.find((item) => item.itemEntry === row.entry);
			item.quality = row.quality;
		}

		return data;
	}

	private async getMounts(realm: string, charGuid: number): Promise<IMount[]> {
		const [rows] = await this.armory.getCharactersDb(realm).query({
			sql: `
				SELECT spell
				FROM character_spell
				WHERE guid = ? AND spell IN (?)
			`,
			values: [charGuid, this.mountSpells],
			timeout: this.armory.config.dbQueryTimeout,
		});

		return (rows as RowDataPacket[]).map((row) => this.mountBySpellId[row.spell]).filter((m) => m !== undefined);
	}

	private async getCharacterSkillsAndProfessions(
		realm: string,
		charData: ICharacterData,
	): Promise<{ professions: ICharacterProfession[]; weaponSkills: ICharacterSkill[]; languages: ICharacterSkill[] }> {
		const skillIds = this.armory.professions.getProfessionSkillIds();
		if (skillIds.length === 0) {
			return { professions: [], weaponSkills: [], languages: [] };
		}

		const db = this.armory.getCharactersDb(realm);
		const [skillRows] = await db.query({
			sql: "SELECT skill, value, max FROM character_skills WHERE guid = ? AND skill IN (?)",
			values: [charData.guid, skillIds],
			timeout: this.armory.config.dbQueryTimeout,
		});

		const [spellRows] = await db.query({
			sql: "SELECT spell FROM character_spell WHERE guid = ?",
			values: [charData.guid],
			timeout: this.armory.config.dbQueryTimeout,
		});
		const learnedSpells = new Set<number>((spellRows as RowDataPacket[]).map((r) => r.spell));
		const [rewardedQuestRows] = await db.query({
			sql: "SELECT quest FROM character_queststatus_rewarded WHERE guid = ? AND quest IN (12889, 13843)",
			values: [charData.guid],
			timeout: this.armory.config.dbQueryTimeout,
		});
		for (const q of rewardedQuestRows as RowDataPacket[]) {
			if (q.quest === 12889 || q.quest === 13843) {
				learnedSpells.add(55252);
			}
		}

		const professionSpecializations: { [skillId: number]: { spellId: number; name: string; icon: string }[] } = {
			164: [
				{ spellId: 9787, name: "Weaponsmith", icon: "inv_sword_25" },
				{ spellId: 9788, name: "Armorsmith", icon: "inv_chest_plate04" },
				{ spellId: 17039, name: "Master Swordsmith", icon: "inv_sword_41" },
				{ spellId: 17040, name: "Master Hammersmith", icon: "inv_hammer_23" },
				{ spellId: 17041, name: "Master Axesmith", icon: "inv_axe_05" },
			],
			165: [
				{ spellId: 10656, name: "Dragonscale Leatherworking", icon: "inv_misc_monsterscales_03" },
				{ spellId: 10658, name: "Elemental Leatherworking", icon: "spell_fire_volcano" },
				{ spellId: 10660, name: "Tribal Leatherworking", icon: "spell_nature_nullward" },
			],
			171: [
				{ spellId: 28672, name: "Transmutation Master", icon: "inv_relics_totemoflife" },
				{ spellId: 28675, name: "Potion Master", icon: "inv_relics_totemoflife" },
				{ spellId: 28677, name: "Elixir Master", icon: "inv_relics_totemoflife" },
			],
			197: [
				{ spellId: 26797, name: "Spellfire Tailoring", icon: "spell_holy_blessingofprotection" },
				{ spellId: 26798, name: "Mooncloth Tailoring", icon: "inv_fabric_moonrag_01" },
				{ spellId: 26801, name: "Shadoweave Tailoring", icon: "inv_fabric_felrag" },
			],
			762: [{ spellId: 54197, name: "Cold Weather Flying", icon: "spell_frost_arcticwinds" }],
			202: [
				{ spellId: 20219, name: "Gnomish Engineer", icon: "inv_gizmo_02" },
				{ spellId: 20222, name: "Goblin Engineer", icon: "spell_fire_selfdestruct" },
			],
		};
		const skillRankSpells: { [skillId: number]: number[] } = {
			129: [],
			164: [],
			165: [],
			171: [],
			182: [],
			185: [],
			186: [],
			197: [],
			202: [],
			333: [],
			356: [],
			393: [],
			755: [],
			762: [34091, 34090, 33391, 33388],
			773: [],
		};
		const ridingRankIcons: { [spellId: number]: string } = {
			33388: "spell_nature_swiftness",
			33391: "spell_nature_swiftness",
			34090: "spell_nature_swiftness",
			34091: "spell_nature_swiftness",
		};
		const skillBaseSpells: { [skillId: number]: number } = {
			43: 201,
			44: 196,
			45: 264,
			46: 266,
			54: 198,
			55: 202,
			95: 5009,
			98: 668,
			109: 669,
			111: 672,
			113: 671,
			115: 670,
			129: 3273,
			136: 227,
			160: 199,
			162: 203,
			164: 2018,
			165: 2108,
			171: 2259,
			172: 197,
			173: 1180,
			176: 2567,
			182: 2366,
			185: 2550,
			186: 2575,
			197: 3908,
			202: 4036,
			226: 5011,
			228: 5009,
			229: 200,
			313: 7340,
			315: 7341,
			333: 7411,
			356: 7620,
			393: 8613,
			473: 15590,
			673: 17737,
			755: 25229,
			759: 28879,
			760: 28880,
			762: 33388,
			773: 45357,
		};
		const professions: ICharacterProfession[] = [];
		const weaponSkills: ICharacterSkill[] = [];
		const languages: ICharacterSkill[] = [];
		const learnedWeaponSkillIds = new Set<number>();

		for (const row of skillRows as RowDataPacket[]) {
			const skill = this.armory.professions.getProfession(row.skill);
			if (skill === undefined) continue;

			if (skill.isWeaponSkill) {
				learnedWeaponSkillIds.add(skill.id);
				weaponSkills.push({
					id: skill.id,
					spellId: skillBaseSpells[skill.id] ?? null,
					name: skill.name,
					icon: skill.icon,
					value: row.value,
					max: row.max,
					learned: true,
				});
			} else if (skill.isLanguage) {
				languages.push({
					id: skill.id,
					spellId: skillBaseSpells[skill.id] ?? null,
					name: skill.name,
					icon: skill.icon,
					value: row.value,
					max: row.max,
					learned: true,
				});
			} else {
				const allianceOnlySpells = new Set<number>([60867, 62044, 62045, 62049, 62050, 62051]);
				const hordeOnlySpells = new Set<number>([60866, 66034, 66035, 66036, 66037, 66038]);
				const isHorde = [2, 5, 6, 8, 10].includes(charData.race);
				const factionBit = isHorde ? 2 : 1;
				const recipes: (IRecipe & { learned: boolean; difficulty: RecipeDifficulty; difficultyLabel: string })[] = [];
				for (const recipe of this.armory.professions.getRecipesForProfession(skill.id)) {
					if (recipe.reqSpellId > 0 && !learnedSpells.has(recipe.reqSpellId)) {
						continue;
					}
					const learned = learnedSpells.has(recipe.spellId) || (recipe.acquireMethod === 1 && row.value >= recipe.minSkillLineRank);
					if (
						!learned &&
						((isHorde && allianceOnlySpells.has(recipe.spellId)) ||
							(!isHorde && hordeOnlySpells.has(recipe.spellId)) ||
							(recipe.factionMask !== 3 && (recipe.factionMask & factionBit) === 0))
					) {
						continue;
					}
					const difficulty = getRecipeDifficulty(row.value, recipe);
					recipes.push({ ...recipe, learned, difficulty, difficultyLabel: RecipeDifficultyLabels[difficulty] });
				}
				const learnedCount = recipes.filter((r) => r.learned).length;
				const specs = professionSpecializations[skill.id] ?? [];
				const specializations = specs.filter((sp) => learnedSpells.has(sp.spellId));
				const resolvedSpellId = (skillRankSpells[skill.id] ?? []).find((id) => learnedSpells.has(id)) ?? skillBaseSpells[skill.id] ?? null;
				const resolvedIcon = (skill.id === 762 && resolvedSpellId !== null && ridingRankIcons[resolvedSpellId]) || skill.icon;
				professions.push({
					id: skill.id,
					spellId: resolvedSpellId,
					name: skill.name,
					icon: resolvedIcon,
					specializations,
					isPrimary: skill.isPrimary,
					value: row.value,
					max: row.max,
					learned: true,
					learnedCount,
					recipes,
				});
			}
		}

		const maxWeaponSkill = charData.level * 5;
		for (const ws of this.armory.professions.getWeaponSkills()) {
			if (!learnedWeaponSkillIds.has(ws.id) && this.armory.professions.canRaceClassLearnSkill(ws.id, charData.race, charData.class)) {
				weaponSkills.push({
					id: ws.id,
					spellId: skillBaseSpells[ws.id] ?? null,
					name: ws.name,
					icon: ws.icon,
					value: 0,
					max: maxWeaponSkill,
					learned: false,
				});
			}
		}

		professions.sort((a, b) => Number(b.isPrimary) - Number(a.isPrimary) || a.name.localeCompare(b.name));
		weaponSkills.sort((a, b) => Number(b.learned) - Number(a.learned) || a.name.localeCompare(b.name));
		languages.sort((a, b) => a.name.localeCompare(b.name));
		return { professions, weaponSkills, languages };
	}

	private async getModelViewerItems(equipmentData: IEquipmentData[], charClass: number, transmogOut?: number[][]): Promise<number[][]> {
		if (charClass !== 3) {
			// Keep ranged weapon only if the character is a hunter
			equipmentData = equipmentData.filter((row) => row.slot !== 17);
		}
		const visibleEquipment = equipmentData.filter(
			(item) =>
				[0, 2, 3, 4, 5, 6, 7, 8, 9, 14, 15, 16, 17, 18].includes(item.slot) && // visible slots
				item.itemEntry !== 5976, // filter out Guild Tabard (displays blank otherwise)
		);

		const items: number[][] = [];
		for (const equipment of visibleEquipment) {
			const modifiedAppearance = await this.armory.dbc.itemModifiedAppearance().find((row) => row.itemId === equipment.itemEntry);
			if (modifiedAppearance === undefined) {
				continue;
			}
			let appearance = await this.armory.dbc.itemAppearance().find((row) => row.id === modifiedAppearance.itemAppearanceId);
			if (appearance === undefined) {
				continue;
			}
			appearance = { ...appearance };

			let invType = this.itemInventoryTypes[equipment.itemEntry];
			items.push([invType, appearance.itemDisplayInfoId]);

			if (transmogOut !== undefined) {
				if (equipment.transmog !== undefined) {
					if (equipment.transmog === 1) {
						appearance.itemDisplayInfoId = -1; // Hidden gear piece from transmog
					} else {
						const modifiedAppearance = await this.armory.dbc.itemModifiedAppearance().find((row) => row.itemId === equipment.transmog);
						if (modifiedAppearance !== undefined) {
							const tmogAppearance = await this.armory.dbc.itemAppearance().find((row) => row.id === modifiedAppearance.itemAppearanceId);
							if (tmogAppearance !== undefined) {
								appearance = tmogAppearance;
								invType = this.itemInventoryTypes[equipment.transmog];
							}
						}
					}
				}
				transmogOut.push([invType, appearance.itemDisplayInfoId]);
			}
		}

		return items;
	}

	private parseEnchantmentsString(enchantments: string): number[] {
		return enchantments
			.trim()
			.split(" ")
			.map((enchant) => parseInt(enchant))
			.filter((enchant) => enchant !== 0);
	}

	private getGemsFromEnchantments(enchantments: string): number[] {
		return this.parseEnchantmentsString(enchantments)
			.filter((enchant) => enchant in this.enchantSrcItems && this.enchantSrcItems[enchant] in this.gemItems)
			.map((enchant) => this.enchantSrcItems[enchant]);
	}

	private filterEnchantments(item: number, enchantments: string): number[] {
		const socketBonus = this.itemSocketBonuses[item];
		return this.parseEnchantmentsString(enchantments).filter(
			(enchant) => enchant in this.enchantSrcItems && !(this.enchantSrcItems[enchant] in this.gemItems) && enchant !== socketBonus,
		);
	}

	private getCustomizationOptions(charData: ICharacterData): ICustomizationOption[] {
		const data = this.armory.characterCustomization.getCharacterCustomizationData(charData.race, charData.gender);
		const options = [];
		const setOptionByChoiceIndex = (optionName: string, choiceIndex: number) => {
			const option = data["Options"].find((opt) => opt.Name === optionName);
			if (option !== undefined) {
				const choice = option.Choices.find((choice) => choice.OrderIndex === choiceIndex);
				if (choice !== undefined) {
					options.push({ optionId: option.Id, choiceId: choice.Id });
				}
			}
		};
		const setOptionByChoiceName = (optionName: string, choiceName: string) => {
			const option = data["Options"].find((opt) => opt.Name === optionName);
			if (option !== undefined) {
				const choice = option.Choices.find((ch) => ch.Name === choiceName);
				if (choice !== undefined) {
					options.push({ optionId: option.Id, choiceId: choice.Id });
				}
			}
		};
		const setOptionByChoiceId = (optionName: string, choiceId: number) => {
			const option = data["Options"].find((opt) => opt.Name === optionName);
			if (option !== undefined) {
				options.push({ optionId: option.Id, choiceId: choiceId });
			}
		};

		const optionMapping = {
			Face: charData.face,
			"Skin Color": charData.skin,
			"Hair Style": charData.hairStyle,
			"Hair Color": charData.hairColor,
		};
		for (const optionName in optionMapping) {
			setOptionByChoiceIndex(optionName, optionMapping[optionName]);
		}

		// Race-specific customization options
		switch (charData.race) {
			case 1: // Human
				if (charData.gender === 0) {
					setOptionByChoiceName(
						"Mustache",
						{ 0: "Horseshoe", 1: "Brush", 2: "Horseshoe", 3: "None", 4: "Brush", 5: "Brush", 6: "Horseshoe", 7: "Brush", 8: "None" }[
							charData.facialStyle
						],
					);
					setOptionByChoiceName(
						"Beard",
						{ 0: "Short", 1: "Chin Puff", 2: "Soul Patch", 3: "Goatee", 4: "Goatee", 5: "None", 6: "Goatee", 7: "None", 8: "None" }[
							charData.facialStyle
						],
					);
					setOptionByChoiceName(
						"Sideburns",
						{ 0: "Medium", 1: "None", 2: "None", 3: "Medium", 4: "Long", 5: "Long", 6: "None", 8: "None", 7: "None" }[charData.facialStyle],
					);
					setOptionByChoiceName("Eyebrows", "Natural");
					setOptionByChoiceName("Face Shape", "Narrow");
					setOptionByChoiceId(
						"Eye Color",
						{ 0: 4138, 1: 4140, 2: 4130, 3: 4136, 4: 4141, 5: 4134, 6: 4130, 7: 4138, 8: 4144, 9: 4135, 10: 4126, 11: 4136 }[charData.face],
					);
				} else {
					setOptionByChoiceIndex("Piercings", charData.facialStyle);
					setOptionByChoiceName("Eyebrows", "Natural");
					setOptionByChoiceName("Face Shape", "Narrow");
					setOptionByChoiceName("Makeup", "None");
					setOptionByChoiceName("Necklace", "None");
					setOptionByChoiceId(
						"Eye Color",
						{
							0: 4162,
							1: 4153,
							2: 4161,
							3: 4164,
							4: 4154,
							5: 4160,
							6: 4160,
							7: 4157,
							8: 4152,
							9: 4154,
							10: 4155,
							11: 4165,
							12: 4163,
							13: 4155,
							14: 4151,
						}[charData.face],
					);
				}
				if (charData.class === 6) {
					// Death Knight
					setOptionByChoiceId("Eye Color", charData.gender === 0 ? 4534 : 4535);
				}
				break;
			case 3: // Dwarf
				setOptionByChoiceName("Tattoo", "None");
				setOptionByChoiceIndex("Tattoo Color", 0);
				setOptionByChoiceIndex("Eyebrows", 0);
				if (charData.gender === 0) {
					setOptionByChoiceName(
						"Mustache",
						{
							0: "Trimmed",
							1: "Bushy",
							2: "Grand",
							3: "Thin Braids",
							4: "Wise",
							5: "Thick Braids",
							6: "Fancy",
							7: "Bold",
							8: "Tied",
							9: "None",
							10: "None",
						}[charData.facialStyle],
					);
					setOptionByChoiceIndex("Beard", charData.facialStyle);
					setOptionByChoiceName("Earrings", "None");
					setOptionByChoiceName("Nose Ring", "None");
					setOptionByChoiceIndex("Eye Color", 0); // TODO
				} else {
					setOptionByChoiceIndex("Earrings", { 0: 0, 1: 1, 2: 2, 3: 3, 4: 0, 5: 4 }[charData.facialStyle]);
					setOptionByChoiceName(
						"Piercings",
						{ 0: "None", 1: "None", 2: "None", 3: "None", 4: "Right Nostril", 5: "None" }[charData.facialStyle],
					);
					setOptionByChoiceIndex("Eye Color", 0); // TODO
				}
				if (charData.class === 6) {
					// Death Knight
					setOptionByChoiceId("Eye Color", charData.gender === 0 ? 5559 : 5587);
				}
				break;
			case 7: // Gnome
				if (charData.gender === 0) {
					setOptionByChoiceIndex("Mustache", charData.facialStyle > 1 ? charData.facialStyle - 1 : 0);
					setOptionByChoiceIndex("Beard", charData.facialStyle < 7 ? charData.facialStyle : 0);
					setOptionByChoiceIndex("Eyebrows", charData.facialStyle < 6 ? charData.facialStyle : 1);
					setOptionByChoiceIndex("Eye Color", 0); // TODO
				} else {
					setOptionByChoiceIndex("Earrings", charData.facialStyle);
					setOptionByChoiceId("Earring Color", 8796);
					setOptionByChoiceIndex("Eye Color", 0); // TODO
				}
				if (charData.class === 6) {
					// Death Knight
					setOptionByChoiceId("Eye Color", charData.gender === 0 ? 5629 : 5643);
				}
				break;
			case 4: // Night Elf
				setOptionByChoiceName("Vines", "None");
				setOptionByChoiceIndex("Vine Color", 0);
				setOptionByChoiceName("Ears", "Thin");
				setOptionByChoiceName("Scars", "None");
				if (charData.gender === 0) {
					setOptionByChoiceName(
						"Sideburns",
						{ 0: "None", 1: "Groomed", 2: "None", 3: "Short", 4: "Medium", 5: "Groomed" }[charData.facialStyle],
					);
					setOptionByChoiceName("Mustache", { 0: "None", 1: "Groomed", 2: "None", 3: "Thin", 4: "None", 5: "None" }[charData.facialStyle]);
					setOptionByChoiceName("Beard", { 0: "None", 1: "Trimmed", 2: "Full", 3: "None", 4: "Short", 5: "Long" }[charData.facialStyle]);
					setOptionByChoiceName("Eyebrows", { 0: "Shaved", 1: "Short", 2: "Long", 3: "Flat", 4: "Short", 5: "Owl" }[charData.facialStyle]);
				} else {
					setOptionByChoiceName("Eyebrows", "Long");
					setOptionByChoiceIndex("Markings", charData.facialStyle + 1);
					setOptionByChoiceIndex("Markings Color", { 0: 1, 1: 2, 2: 3, 3: 4, 4: 5, 5: 3, 6: 6, 7: 7 }[charData.hairColor]);
				}
				setOptionByChoiceName("Blindfold", "");
				setOptionByChoiceName("Headdress", "None");
				setOptionByChoiceName("Earrings", "None");
				setOptionByChoiceName("Nose Ring", "None");
				setOptionByChoiceName("Necklace", "None");
				setOptionByChoiceName("Horns", "None");
				setOptionByChoiceName("Tattoo", "None");
				setOptionByChoiceName("Tattoo Color", "None");
				if (charData.class === 6) {
					// Death Knight
					setOptionByChoiceId("Eye Color", charData.gender === 0 ? 7618 : 7634);
				} else {
					setOptionByChoiceId("Eye Color", charData.gender === 0 ? 7610 : 7619);
				}
				break;
			case 11: // Draenei
				setOptionByChoiceName("Circlet", "None");
				setOptionByChoiceId("Jewelry Color", charData.gender === 0 ? 8707 : 8646);
				setOptionByChoiceName("Horn Decoration", "None");
				setOptionByChoiceName("Tail", charData.gender === 0 ? "Long" : "Short");
				if (charData.gender === 0) {
					setOptionByChoiceName(
						"Facial Hair",
						{ 0: "Bare", 1: "Bare", 2: "Burns", 3: "Chops", 4: "Mustache", 5: "Soul Patch", 6: "Handlebar", 7: "Bare" }[
							charData.facialStyle
						],
					);
					setOptionByChoiceName(
						"Tendrils",
						{ 0: "None", 1: "Splayed", 2: "Double", 3: "Fanned", 4: "Single", 5: "Paired", 6: "Uniform", 7: "Twin" }[charData.facialStyle],
					);
				} else {
					setOptionByChoiceName(
						"Horns",
						{ 0: "Sweeping", 1: "Curled", 2: "Curved", 3: "Thick", 4: "Wide", 5: "Grand", 6: "Short" }[charData.facialStyle],
					);
				}
				if (charData.class === 6) {
					// Death Knight
					setOptionByChoiceId("Eye Color", charData.gender === 0 ? 6977 : 6979);
				} else {
					setOptionByChoiceId("Eye Color", charData.gender === 0 ? 6976 : 6978);
				}
				break;
			case 2: // Orc
				setOptionByChoiceName("Scars", "None");
				setOptionByChoiceName("Grime", "None");
				setOptionByChoiceName("Tattoo", "None");
				setOptionByChoiceName("War Paint", "None");
				setOptionByChoiceName("War Paint Color", "None");
				if (charData.gender === 0) {
					setOptionByChoiceName(
						"Beard",
						{
							0: "None",
							1: "Stubble",
							2: "Thick",
							3: "Full",
							4: "Tied",
							5: "Braid",
							6: "Twin Braids",
							7: "None",
							8: "Ringed",
							9: "Split",
							10: "Goatee",
						}[charData.facialStyle],
					);
					setOptionByChoiceName(
						"Sideburns",
						{ 0: "None", 1: "None", 2: "Full", 3: "Low", 4: "Full", 5: "None", 6: "None", 7: "Braids", 8: "None", 9: "Full", 10: "Thick" }[
							charData.facialStyle
						],
					);
					setOptionByChoiceName("Earrings", "None");
					setOptionByChoiceName("Nose Ring", "None");
					setOptionByChoiceName("Tusks", "Natural");
					setOptionByChoiceName("Upright", "Hunched");
					setOptionByChoiceIndex("Eye Color", 0); // TODO
				} else {
					setOptionByChoiceIndex("Earrings", { 0: 0, 1: 1, 2: 2, 3: 0, 4: 1, 5: 2, 6: 4 }[charData.facialStyle]);
					setOptionByChoiceIndex("Nose Ring", { 0: 0, 1: 0, 2: 0, 3: 1, 4: 1, 5: 1, 6: 0 }[charData.facialStyle]);
					setOptionByChoiceName("Necklace", "None");
					setOptionByChoiceIndex("Eye Color", 0); // TODO
				}
				if (charData.class === 6) {
					// Death Knight
					setOptionByChoiceId("Eye Color", charData.gender === 0 ? 9289 : 9313);
				}
				break;
			case 5: // Undead
				setOptionByChoiceName("Skin Type", "Bony");
				if (charData.gender === 0) {
					setOptionByChoiceName(
						"Jaw Features",
						{
							0: "Intact",
							1: "Rot-Kissed",
							2: "Intact",
							3: "Slackjawed",
							4: "Drooler",
							5: "Intact",
							6: "Slackjawed",
							7: "Drooler",
							8: "Bonejawed",
							9: "Jawsome",
							10: "Toothy",
							11: "Unhinged",
							12: "Cheeky",
							13: "Loose",
							14: "Intact",
							15: "Slackjawed",
							16: "Slobber",
						}[charData.facialStyle],
					);
					setOptionByChoiceIndex(
						"Face Features",
						{ 0: 0, 1: 0, 2: 1, 3: 1, 4: 1, 5: 2, 6: 3, 7: 3, 8: 0, 9: 0, 10: 0, 11: 0, 12: 0, 13: 0, 14: 4, 15: 4, 16: 0 }[
							charData.facialStyle
						],
					);
					setOptionByChoiceId(
						"Eye Color",
						{
							0: 5330,
							1: 5330,
							2: 6304,
							3: 6304,
							4: 6304,
							5: 5330,
							6: 5330,
							7: 5330,
							8: 5330,
							9: 5330,
							10: 6304,
							11: 6304,
							12: 5330,
							13: 5330,
							14: 5330,
							15: 5330,
							16: 5330,
						}[charData.facialStyle],
					);
				} else {
					setOptionByChoiceName(
						"Face Features",
						{ 0: "None", 1: "None", 2: "Strapped", 3: "Rotting", 4: "None", 5: "None", 6: "None", 7: "Putrid" }[charData.facialStyle],
					);
					setOptionByChoiceName(
						"Jaw Features",
						{ 0: "Intact", 1: "Stitched", 2: "Intact", 3: "Intact", 4: "Bonejawed", 5: "Toothy", 6: "Cheeky", 7: "Intact" }[
							charData.facialStyle
						],
					);
					setOptionByChoiceId(
						"Eye Color",
						{ 0: 5337, 1: 5337, 2: 6305, 3: 5337, 4: 5337, 5: 6305, 6: 5337, 7: 5337 }[charData.facialStyle],
					);
				}
				if (charData.class === 6) {
					// Death Knight
					setOptionByChoiceId("Eye Color", charData.gender === 0 ? 5344 : 5345);
				}
				break;
			case 6: // Tauren
				setOptionByChoiceIndex("Horn Style", charData.hairStyle);
				setOptionByChoiceIndex("Horn Color", charData.hairColor);
				setOptionByChoiceName("Foremane", "Short");
				setOptionByChoiceName("Face Paint", "None");
				setOptionByChoiceName("Headdress", "None");
				setOptionByChoiceName("Necklace", "None");
				setOptionByChoiceIndex("Jewelry Color", 0);
				setOptionByChoiceName("Flower", "None");
				setOptionByChoiceName("Body Paint", "None");
				setOptionByChoiceIndex("Paint Color", 0);
				if (charData.gender === 0) {
					setOptionByChoiceName(
						"Hair",
						{ 0: "Mane", 1: "Braids", 2: "Chops", 3: "Sideburns", 4: "Mane", 5: "Wrapped", 6: "Braids" }[charData.facialStyle],
					);
					setOptionByChoiceName(
						"Facial Hair",
						{ 0: "Clean", 1: "Braid", 2: "Beard", 3: "Wrapped", 4: "Curtain", 5: "Clean", 6: "Split" }[charData.facialStyle],
					);
					setOptionByChoiceName(
						"Nose Ring",
						{ 0: "None", 1: "Small", 2: "Open", 3: "None", 4: "None", 5: "Bead", 6: "Open" }[charData.facialStyle],
					);
					setOptionByChoiceIndex("Eye Color", 0); // TODO
				} else {
					setOptionByChoiceIndex("Hair", charData.facialStyle);
					setOptionByChoiceName("Earrings", "None");
					setOptionByChoiceName("Nose Ring", "None");
					setOptionByChoiceIndex("Eye Color", 0); // TODO
				}
				if (charData.class === 6) {
					// Death Knight
					setOptionByChoiceId("Eye Color", charData.gender === 0 ? 7281 : 7289);
				}
				break;
			case 8: // Troll
				setOptionByChoiceName("Body Paint", "None");
				setOptionByChoiceName("Body Paint Color", "None");
				setOptionByChoiceName("Piercing", "None");
				if (charData.gender === 0) {
					setOptionByChoiceName(
						"Tusks",
						{
							0: "Tusked",
							1: "Gougers",
							2: "Mammoth",
							3: "Spears",
							4: "Bridle",
							5: "Tusked",
							6: "Gougers",
							7: "Mammoth",
							8: "Spears",
							9: "Bridle",
							10: "Gougers",
						}[charData.facialStyle],
					);
					setOptionByChoiceName(
						"Face Paint",
						{
							0: "None",
							1: "None",
							2: "None",
							3: "None",
							4: "None",
							5: "Berserker",
							6: "Fangs",
							7: "Mask",
							8: "Oni",
							9: "Prophet",
							10: "War",
						}[charData.facialStyle],
					);
					setOptionByChoiceIndex("Face Paint Color", charData.hairColor + 1);
					setOptionByChoiceName("Earrings", "None");
					setOptionByChoiceIndex("Eye Color", 0); // TODO
				} else {
					setOptionByChoiceIndex("Tusks", charData.facialStyle);
					setOptionByChoiceName("Face Paint", "None");
					setOptionByChoiceIndex("Face Paint Color", 0);
					setOptionByChoiceName("Earrings", "Hoops");
					setOptionByChoiceIndex("Eye Color", 0); // TODO
				}
				if (charData.class === 6) {
					// Death Knight
					setOptionByChoiceId("Eye Color", charData.gender === 0 ? 8451 : 8468);
				}
				break;
			case 10: // Blood Elf
				setOptionByChoiceName("Ears", "Long");
				setOptionByChoiceName("Horns", "None");
				setOptionByChoiceName("Blindfold", "None");
				setOptionByChoiceName("Tattoo", "None");
				setOptionByChoiceIndex("Tattoo Color", 0);
				if (charData.gender === 0) {
					setOptionByChoiceIndex("Facial Hair", charData.facialStyle);
				} else {
					setOptionByChoiceIndex("Earrings", charData.facialStyle);
					setOptionByChoiceIndex("Jewelry Color", 0);
					setOptionByChoiceName("Necklace", "None");
					setOptionByChoiceName("Armbands", "None");
					setOptionByChoiceName("Bracelets", "None");
				}
				if (charData.class === 6) {
					// Death Knight
					setOptionByChoiceId("Eye Color", charData.gender === 0 ? 6586 : 6605);
				} else {
					setOptionByChoiceId("Eye Color", charData.gender === 0 ? 6570 : 6589);
				}
				break;
		}
		if ([4, 6].includes(charData.race)) {
			// Races that can choose the druid class
			setOptionByChoiceIndex("Bear Form", 0);
			setOptionByChoiceIndex("Cat Form", 0);
			setOptionByChoiceIndex("Aquatic Form", 0);
			setOptionByChoiceIndex("Travel Form", 0);
			setOptionByChoiceIndex("Flight Form", 0);
			setOptionByChoiceIndex("Moonkin Form", 0);
		}

		return options;
	}

	private async getTalents(realm: string, character: number): Promise<number[][]> {
		const [rows] = await this.armory.getCharactersDb(realm).query({
			sql: `
				SELECT spell, specMask
				FROM character_talent
				WHERE guid = ?
			`,
			values: [character],
			timeout: this.armory.config.dbQueryTimeout,
		});

		const talents: number[][] = [[], []];
		for (const row of rows as RowDataPacket[]) {
			if (row.specMask === 1 || row.specMask === 3) {
				talents[0].push(row.spell);
			}
			if (row.specMask === 2 || row.specMask === 3) {
				talents[1].push(row.spell);
			}
		}

		return talents;
	}

	private async getTalentTrees(classId: number) {
		const items = await this.armory.dbc
			.talentTab()
			.filter((tab) => tab.classMask === Math.pow(2, classId - 1))
			.map(async (tab) => {
				const icon = await this.armory.dbc.spellIcon().find((icon) => icon.id === tab.spellIconId);
				const spells = await this.armory.dbc
					.talent()
					.filter((row) => row.tabId === tab.id)
					.map(async (row) => {
						const spell = await this.armory.dbc.spell().find((spell) => spell.id === row.spellRank0);
						const icon = await this.armory.dbc.spellIcon().find((icon) => icon.id === spell?.spellIconId);
						return { ...row, icon: this.processSpellIconTexture(icon?.textureFilename ?? "") };
					})
					.toArray();
				return {
					name: tab.nameLang0,
					icon: this.processSpellIconTexture(icon.textureFilename),
					spells: await Promise.all(spells),
				};
			})
			.toArray();
		return await Promise.all(items);
	}

	private processSpellIconTexture(texturePath: string): string {
		return texturePath.toLowerCase().replace("interface\\icons\\", "").replace("interface\\spellbook\\", "").replace(/\.$/, "");
	}

	private async getGlyphs(realm: string, character: number): Promise<number[][]> {
		const [rows] = await this.armory.getCharactersDb(realm).query({
			sql: `
				SELECT guid, talentGroup, glyph1, glyph2, glyph3, glyph4, glyph5, glyph6
				FROM character_glyphs
				WHERE guid = ?
			`,
			values: [character],
			timeout: this.armory.config.dbQueryTimeout,
		});

		const glyphs: number[][] = [[], []];
		for (const row of rows as RowDataPacket[]) {
			const glyphIds = [row.glyph1, row.glyph2, row.glyph3, row.glyph4, row.glyph5, row.glyph6].filter((id) => id !== 0);
			for (const glyphId of glyphIds) {
				const glyph = await this.armory.dbc.glyphProperties().find((g) => g.id === glyphId);
				if (glyph === undefined) {
					continue;
				}
				glyphs[row.talentGroup].push(glyph.spellId);
			}
		}

		return glyphs;
	}

	private async getAchievements(
		realm: string,
		charData: ICharacterData,
	): Promise<{ achievements: IAchievement[]; earned: { [key: number]: number } }> {
		const promises = await this.armory.dbc
			.achievement()
			.filter((ach) => ach.faction === -1 || ach.faction === Utils.getFactionFromRaceId(charData.race))
			.map(async (ach) => {
				const icon = await this.armory.dbc.spellIcon().find((icon) => icon.id === ach.iconId);
				return {
					id: ach.id,
					category: ach.category,
					title: ach.titleLang0,
					description: ach.descriptionLang0,
					points: ach.points,
					icon: this.processSpellIconTexture(icon?.textureFilename ?? ""),
				};
			})
			.toArray();
		const achievements = await Promise.all(promises);

		const [rows] = await this.armory.getCharactersDb(realm).query({
			sql: `
				SELECT achievement, date
				FROM character_achievement
				WHERE guid = ?
			`,
			values: [charData.guid],
			timeout: this.armory.config.dbQueryTimeout,
		});
		const earned: { [key: number]: number } = {};
		for (const row of rows as RowDataPacket[]) {
			earned[row.achievement] = row.date;
		}

		return {
			achievements,
			earned,
		};
	}

	private async getPvpKills(realm: string, charGuid: number): Promise<{ total: number; today: number; yesterday: number }> {
		const [rows] = await this.armory.getCharactersDb(realm).query({
			sql: `
				SELECT totalKills, todayKills, yesterdayKills
				FROM characters
				WHERE guid = ?
			`,
			values: [charGuid],
			timeout: this.armory.config.dbQueryTimeout,
		});
		const row = rows[0];

		return {
			total: row.totalKills,
			today: row.todayKills,
			yesterday: row.yesterdayKills,
		};
	}

	private async getArenaTeams(realm: string, charGuid: number): Promise<IArenaTeam[]> {
		const [rows] = await this.armory.getCharactersDb(realm).query({
			sql: `
				SELECT
					arena_team.arenaTeamId AS id, arena_team.name, arena_team.type, arena_team.rating, arena_team.seasonWins, arena_team.seasonGames,
					arena_team.backgroundColor AS background, arena_team.emblemStyle, arena_team.emblemColor, arena_team.borderStyle, arena_team.borderColor
				FROM arena_team_member
				LEFT JOIN arena_team ON arena_team_member.arenaTeamId = arena_team.arenaTeamId
				WHERE guid = ?
				ORDER BY arena_team.type ASC
			`,
			values: [charGuid],
			timeout: this.armory.config.dbQueryTimeout,
		});

		return (rows as IArenaTeam[]).map((row) => {
			row.emblem = Utils.makeEmblemObject(row, false);
			return row;
		});
	}
}
