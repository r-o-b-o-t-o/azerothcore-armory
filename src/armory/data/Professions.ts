import { DbcManager, ISkillLineAbilityDbc, ISkillLineDbc, ISkillRaceClassInfoDbc, ISpellDbc } from "./DbcReader";

export const ProfessionPrimaryCategoryId = 11;
export const ProfessionSecondaryCategoryId = 9;
export const WeaponSkillCategoryId = 6;
export const LanguageSkillCategoryId = 10;

export const StandardProfessionSkillIds = [129, 164, 165, 171, 182, 185, 186, 197, 202, 333, 356, 393, 755, 762, 773];

const ProfessionRankPrefixes = ["Apprentice", "Journeyman", "Expert", "Artisan", "Master", "Grand Master"];
const DefaultProfessionIcon = "inv_misc_questionmark";

export type RecipeDifficulty = "optimal" | "medium" | "easy" | "trivial";

export const RecipeDifficultyLabels: { [key in RecipeDifficulty]: string } = {
	optimal: "Optimal",
	medium: "Medium",
	easy: "Easy",
	trivial: "Trivial",
};

export interface IProfession {
	id: number;
	name: string;
	icon: string;
	categoryId: number;
	isPrimary: boolean;
	isWeaponSkill: boolean;
	isLanguage: boolean;
}

export interface IRecipe {
	spellId: number;
	name: string;
	icon: string;
	createdItemId: number;
	acquireMethod: number;
	minSkillLineRank: number;
	trivialSkillLineRankHigh: number;
	trivialSkillLineRankLow: number;
	reqSpellId: number;
	factionMask: number;
	professionId: number;
}

export function getRecipeDifficulty(skillValue: number, recipe: IRecipe): RecipeDifficulty {
	const low = recipe.trivialSkillLineRankLow;
	const high = recipe.trivialSkillLineRankHigh;
	if (high === 0 && low === 0) return "optimal";
	if (skillValue < low) return "optimal";
	const mid = Math.floor((low + high) / 2);
	if (skillValue < mid) return "medium";
	if (skillValue < high) return "easy";
	return "trivial";
}

export class ProfessionData {
	private dbc: DbcManager;
	private loadPromise: Promise<void>;
	private professions: IProfession[] = [];
	private allSkills: IProfession[] = [];
	private skillById: { [id: number]: IProfession } = {};
	private raceClassRulesBySkillId: { [id: number]: ISkillRaceClassInfoDbc[] } = {};
	private recipesByProfessionId: { [id: number]: IRecipe[] } = {};
	private recipeBySpellId: { [id: number]: IRecipe } = {};
	private recipeSpellIds: number[] = [];

	public constructor(dbc: DbcManager) {
		this.dbc = dbc;
	}

	public load(): Promise<void> {
		if (this.loadPromise === undefined) this.loadPromise = this.loadData();
		return this.loadPromise;
	}

	public getProfessions(): IProfession[] {
		return this.professions;
	}
	public getPrimaryProfessions(): IProfession[] {
		return this.professions.filter((p) => p.isPrimary);
	}
	public getSecondaryProfessions(): IProfession[] {
		return this.professions.filter((p) => !p.isPrimary);
	}
	public getWeaponSkills(): IProfession[] {
		return this.allSkills.filter((s) => s.isWeaponSkill);
	}
	public getProfession(id: number): IProfession {
		return this.skillById[id];
	}
	public getProfessionSkillIds(): number[] {
		return this.allSkills.map((s) => s.id);
	}
	public getRecipesForProfession(id: number): IRecipe[] {
		return this.recipesByProfessionId[id] ?? [];
	}
	public getRecipeBySpellId(id: number): IRecipe {
		return this.recipeBySpellId[id];
	}
	public getRecipeSpellIds(professionId?: number): number[] {
		return professionId === undefined ? this.recipeSpellIds : this.recipesByProfessionId[professionId]?.map((r) => r.spellId) ?? [];
	}

	public canRaceClassLearnSkill(skillId: number, raceId: number, classId: number): boolean {
		const rules = this.raceClassRulesBySkillId[skillId];
		if (!rules || rules.length === 0) return true;
		const raceBit = 1 << (raceId - 1);
		const classBit = 1 << (classId - 1);
		return rules.some((r) => (r.raceMask === 0 || (r.raceMask & raceBit) !== 0) && (r.classMask === 0 || (r.classMask & classBit) !== 0));
	}
	private async loadData(): Promise<void> {
		const skillLines = await this.dbc.skillLine().toArray();
		const skillLineAbilities = await this.dbc.skillLineAbility().toArray();
		if (skillLines.length === 0 || skillLineAbilities.length === 0) return;

		for (const info of await this.dbc.skillRaceClassInfo().toArray()) {
			(this.raceClassRulesBySkillId[info.skillLine] ??= []).push(info);
		}

		const spellIconById: { [id: number]: string } = {};
		for (const si of await this.dbc.spellIcon().toArray()) {
			spellIconById[si.id] = this.processSpellIconTexture(si.textureFilename);
		}

		const itemIconByDisplayId: { [id: number]: string } = {};
		for (const info of await this.dbc.itemDisplayInfo().toArray()) {
			if (info.inventoryIcon0) itemIconByDisplayId[info.id] = String(info.inventoryIcon0).toLowerCase();
		}

		const itemIconByItemId: { [id: number]: string } = {};
		for (const item of await this.dbc.item().toArray()) {
			const icon = itemIconByDisplayId[item.displayInfoId];
			if (icon !== undefined) itemIconByItemId[item.id] = icon;
		}

		const spellById: { [id: number]: ISpellDbc } = {};
		for (const spell of await this.dbc.spell().toArray()) spellById[spell.id] = spell;

		const abilitiesBySkillLine: { [id: number]: ISkillLineAbilityDbc[] } = {};
		for (const a of skillLineAbilities) (abilitiesBySkillLine[a.skillLine] ??= []).push(a);

		const professionSkillLineIds = new Set<number>(StandardProfessionSkillIds);
		for (const sl of skillLines) {
			if (sl.categoryId === ProfessionPrimaryCategoryId) professionSkillLineIds.add(sl.id);
		}

		for (const sl of skillLines) {
			const name = sl.displayNameLang0;
			if (!name) continue;
			const isProfession = professionSkillLineIds.has(sl.id);
			const isWeaponSkill = sl.categoryId === WeaponSkillCategoryId;
			const isLanguage = sl.categoryId === LanguageSkillCategoryId;
			if (!isProfession && !isWeaponSkill && !isLanguage) continue;

			const skill: IProfession = {
				id: sl.id,
				name,
				icon: spellIconById[sl.spellIconId] ?? DefaultProfessionIcon,
				categoryId: sl.categoryId,
				isPrimary: sl.categoryId === ProfessionPrimaryCategoryId,
				isWeaponSkill,
				isLanguage,
			};
			this.allSkills.push(skill);
			this.skillById[skill.id] = skill;

			if (isProfession) {
				const recipes = this.buildRecipesForSkillLine(sl, abilitiesBySkillLine[sl.id] ?? [], spellById, spellIconById, itemIconByItemId);
				this.professions.push(skill);
				this.recipesByProfessionId[skill.id] = recipes;
				for (const r of recipes) {
					this.recipeBySpellId[r.spellId] = r;
					this.recipeSpellIds.push(r.spellId);
				}
			}
		}
		this.professions.sort((a, b) => Number(b.isPrimary) - Number(a.isPrimary) || a.name.localeCompare(b.name));
	}

	private buildRecipesForSkillLine(
		sl: ISkillLineDbc,
		abilities: ISkillLineAbilityDbc[],
		spellById: { [id: number]: ISpellDbc },
		spellIconById: { [id: number]: string },
		itemIconByItemId: { [id: number]: string },
	): IRecipe[] {
		const bySpell = new Map<number, IRecipe>();
		for (const a of abilities) {
			const spell = spellById[a.spell];
			if (!spell || !spell.nameLang0 || this.isProfessionRankSpell(spell.nameLang0, sl.displayNameLang0)) continue;
			const effects = [spell.effect0, spell.effect1, spell.effect2];
			const itemTypes = [spell.effectItemType0, spell.effectItemType1, spell.effectItemType2];
			if ((spell.attributes & 0x40) !== 0) continue;
			const existing = bySpell.get(a.spell);
			if (existing && existing.acquireMethod === 1) continue;
			const createIdx = effects.indexOf(24);
			const createdItemId = createIdx >= 0 ? itemTypes[createIdx] : 0;
			const icon =
				(createdItemId > 0 ? itemIconByItemId[createdItemId] : undefined) ?? spellIconById[spell.spellIconId] ?? DefaultProfessionIcon;
			bySpell.set(a.spell, {
				spellId: spell.id,
				name: spell.nameLang0,
				icon,
				createdItemId,
				acquireMethod: a.acquireMethod,
				minSkillLineRank: a.minSkillLineRank,
				trivialSkillLineRankHigh: a.trivialSkillLineRankHigh,
				trivialSkillLineRankLow: a.trivialSkillLineRankLow,
				reqSpellId: a.reqSpell || 0,
				factionMask: a.factionMask !== undefined && Number.isFinite(a.factionMask) ? a.factionMask : 3,
				professionId: sl.id,
			});
		}
		return Array.from(bySpell.values()).sort((a, b) => b.minSkillLineRank - a.minSkillLineRank || a.name.localeCompare(b.name));
	}

	private isProfessionRankSpell(spellName: string, professionName: string): boolean {
		return (
			spellName === professionName ||
			spellName === "Find Herbs" ||
			spellName === "Find Minerals" ||
			ProfessionRankPrefixes.some((p) => spellName === `${p} ${professionName}`)
		);
	}

	private processSpellIconTexture(texturePath: string): string {
		return texturePath.toLowerCase().replace("interface\\icons\\", "").replace("interface\\spellbook\\", "").replace(/\.$/, "");
	}
}
