import * as express from "express";

import { Armory } from "../Armory";
import { IRealmConfig } from "../Config";

interface ICharacterSkillRow {
	guid: number;
	skill: number;
	value: number;
	max: number;
}

interface IRecipeCharacterRow {
	guid: number;
	name: string;
	online: number;
	spell: number;
}

interface IRecipeSearchRow {
	recipeName: string;
	recipeIcon: string;
	spellId: number;
	createdItemId: number;
	professionName: string;
	professionIcon: string;
	crafterName: string;
	skillValue: number;
	skillMax: number;
	online: boolean;
}

interface IOrder {
	column: number;
	dir: number;
}

export class RecipeController {
	private armory: Armory;

	public constructor(armory: Armory) {
		this.armory = armory;
	}

	public async index(req: express.Request, res: express.Response, next: express.NextFunction): Promise<void> {
		await this.armory.professions.load();

		res.render("recipes.hbs", {
			title: "Recipes",
			realms: this.armory.config.realms.map((realm) => realm.name),
			primaryProfessions: this.armory.professions.getPrimaryProfessions(),
			secondaryProfessions: this.armory.professions.getSecondaryProfessions().filter((p) => p.id !== 762),
		});
	}

	public async search(req: express.Request, res: express.Response, next: express.NextFunction): Promise<void> {
		const realmName = req.query.realm as string;
		const realm = realmName === undefined || realmName === "" ? this.armory.config.realms[0] : this.armory.getRealm(realmName);
		if (realm === undefined) {
			return next(400);
		}

		await this.armory.professions.load();

		const professionId = this.parseProfessionId(req.query.profession as string);
		if (professionId === null) {
			return next(400);
		}

		const draw = parseInt(req.query.draw as string, 10) || 0;
		const spellIds = this.armory.professions.getRecipeSpellIds(professionId);
		if (spellIds.length === 0) {
			res.json({ draw, recordsTotal: 0, recordsFiltered: 0, data: [], realm: realm.name });
			return;
		}

		const rows = await this.getRows(realm, professionId, spellIds);
		const searchValue = this.getSearchValue(req);
		const searchedRows = this.filterRows(rows, searchValue);
		const sortedRows = this.sortRows(searchedRows, this.getOrders(req));

		const start = Math.max(0, parseInt(req.query.start as string, 10) || 0);
		let length = parseInt(req.query.length as string, 10);
		if (isNaN(length) || length < 0) {
			length = 25;
		}
		length = Math.min(100, length);

		res.json({
			draw,
			recordsTotal: rows.length,
			recordsFiltered: sortedRows.length,
			data: sortedRows
				.slice(start, start + length)
				.map((row) => [
					row.recipeName,
					row.recipeIcon,
					row.spellId,
					row.createdItemId,
					row.professionName,
					row.professionIcon,
					row.crafterName,
					row.skillValue,
					row.skillMax,
					row.online,
				]),
			realm: realm.name,
		});
	}

	private parseProfessionId(value: string | undefined): number | null | undefined {
		if (value === undefined || value === "" || value === "all") {
			return undefined;
		}

		const professionId = parseInt(value, 10);
		if (isNaN(professionId) || this.armory.professions.getProfession(professionId) === undefined) {
			return null;
		}
		return professionId;
	}

	private async getRows(realm: IRealmConfig, professionId: number | undefined, spellIds: number[]): Promise<IRecipeSearchRow[]> {
		const db = this.armory.getCharactersDb(realm.name);
		const accountAccessJoin = this.armory.config.hideGameMasters
			? `LEFT JOIN \`${realm.authDatabase}\`.\`account_access\` ON \`account_access\`.\`id\` = \`characters\`.\`account\` AND \`account_access\`.\`RealmID\` IN (-1, ${realm.realmId}) AND \`account_access\`.\`gmlevel\` > 0`
			: "";
		const accountAccessWhere = this.armory.config.hideGameMasters ? "AND `account_access`.`id` IS NULL" : "";

		const [characterSpellRows] = await db.query({
			sql: `
				SELECT \`characters\`.\`guid\`, \`characters\`.\`name\`, \`characters\`.\`online\`, \`character_spell\`.\`spell\`
				FROM \`character_spell\`
				JOIN \`characters\` ON \`characters\`.\`guid\` = \`character_spell\`.\`guid\`
				${accountAccessJoin}
				WHERE
					\`character_spell\`.\`spell\` IN (?)
					AND \`characters\`.\`deleteInfos_Account\` IS NULL
					${accountAccessWhere}
			`,
			values: [spellIds],
			timeout: this.armory.config.dbQueryTimeout,
		});
		const characterSpells: IRecipeCharacterRow[] = [...(characterSpellRows as IRecipeCharacterRow[])];
		if (spellIds.includes(55252)) {
			const [scrapbotRows] = await db.query({
				sql: `
					SELECT DISTINCT \`characters\`.\`guid\`, \`characters\`.\`name\`, \`characters\`.\`online\`, 55252 AS \`spell\`
					FROM \`character_queststatus_rewarded\`
					JOIN \`characters\` ON \`characters\`.\`guid\` = \`character_queststatus_rewarded\`.\`guid\`
					${accountAccessJoin}
					WHERE
						\`character_queststatus_rewarded\`.\`quest\` IN (12889, 13843)
						AND \`characters\`.\`deleteInfos_Account\` IS NULL
						${accountAccessWhere}
				`,
				timeout: this.armory.config.dbQueryTimeout,
			});
			const existing55252 = new Set<number>(characterSpells.filter((r) => r.spell === 55252).map((r) => r.guid));
			for (const row of scrapbotRows as IRecipeCharacterRow[]) {
				if (!existing55252.has(row.guid)) {
					characterSpells.push(row);
				}
			}
		}

		if (characterSpells.length === 0) {
			return [];
		}
		const guids = new Set<number>();
		for (const row of characterSpells) {
			guids.add(row.guid);
		}
		const guidList: number[] = [];
		guids.forEach((guid) => guidList.push(guid));

		const skillIds = professionId === undefined ? this.armory.professions.getProfessionSkillIds() : [professionId];
		const [skillRows] = await db.query({
			sql: `
				SELECT guid, skill, value, max
				FROM character_skills
				WHERE guid IN (?) AND skill IN (?)
			`,
			values: [guidList, skillIds],
			timeout: this.armory.config.dbQueryTimeout,
		});

		const skillsByGuid: { [guid: number]: { [skill: number]: ICharacterSkillRow } } = {};
		for (const row of skillRows as ICharacterSkillRow[]) {
			if (skillsByGuid[row.guid] === undefined) {
				skillsByGuid[row.guid] = {};
			}
			skillsByGuid[row.guid][row.skill] = row;
		}

		const rows: IRecipeSearchRow[] = [];
		for (const characterSpell of characterSpells) {
			const recipe = this.armory.professions.getRecipeBySpellId(characterSpell.spell);
			if (recipe === undefined || (professionId !== undefined && recipe.professionId !== professionId)) {
				continue;
			}

			const characterSkills = skillsByGuid[characterSpell.guid];
			if (characterSkills === undefined) {
				continue;
			}
			const skill = characterSkills[recipe.professionId];
			if (skill === undefined) {
				continue;
			}

			const profession = this.armory.professions.getProfession(recipe.professionId);
			if (profession === undefined) {
				continue;
			}

			rows.push({
				recipeName: recipe.name,
				recipeIcon: recipe.icon,
				spellId: recipe.spellId,
				createdItemId: recipe.createdItemId,
				professionName: profession.name,
				professionIcon: profession.icon,
				crafterName: characterSpell.name,
				skillValue: skill.value,
				skillMax: skill.max,
				online: characterSpell.online === 1,
			});
		}

		return rows;
	}

	private getSearchValue(req: express.Request): string {
		const search = req.query.search as { value?: string } | undefined;
		return (search?.value ?? "").trim().toLowerCase();
	}

	private filterRows(rows: IRecipeSearchRow[], searchValue: string): IRecipeSearchRow[] {
		// DataTables' server-side search only kicks in once there are at least 2 characters.
		// With fewer characters we return the top (unfiltered) matches.
		if (searchValue.length < 2) {
			return rows;
		}

		return rows.filter(
			(row) => row.recipeName.toLowerCase().includes(searchValue) || row.professionName.toLowerCase().includes(searchValue),
		);
	}

	private getOrders(req: express.Request): IOrder[] {
		const queryOrders = (req.query.order as { column?: string; dir?: string }[] | undefined) ?? [];
		const orders: IOrder[] = [];
		for (const queryOrder of queryOrders) {
			const column = parseInt(queryOrder.column as string, 10);
			if (isNaN(column) || column < 0 || column > 4) {
				continue;
			}
			orders.push({
				column,
				dir: queryOrder.dir === "desc" ? -1 : 1,
			});
		}

		if (orders.length === 0) {
			orders.push({ column: 0, dir: 1 });
		}
		return orders;
	}

	private sortRows(rows: IRecipeSearchRow[], orders: IOrder[]): IRecipeSearchRow[] {
		return [...rows].sort((a, b) => {
			for (const order of orders) {
				const comparison = this.compareRows(a, b, order.column);
				if (comparison !== 0) {
					return comparison * order.dir;
				}
			}

			return (
				a.recipeName.localeCompare(b.recipeName) ||
				a.professionName.localeCompare(b.professionName) ||
				a.crafterName.localeCompare(b.crafterName) ||
				a.skillValue - b.skillValue
			);
		});
	}

	private compareRows(a: IRecipeSearchRow, b: IRecipeSearchRow, column: number): number {
		switch (column) {
			case 0:
				return a.recipeName.localeCompare(b.recipeName);
			case 1:
				return a.professionName.localeCompare(b.professionName);
			case 2:
				return a.crafterName.localeCompare(b.crafterName);
			case 3:
				return a.skillValue - b.skillValue;
			case 4:
				return Number(a.online) - Number(b.online);
			default:
				return 0;
		}
	}
}
