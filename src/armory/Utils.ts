import * as mysql from "mysql2";
export enum EFaction {
	Horde = 0,
	Alliance = 1,
}

export interface IEmblem {
	icon: string;
	iconColor: string;
	border: string;
	borderColor: string;
	background: string;
}

export class Utils {
	public static raceNames = {
		1: "human",
		2: "orc",
		3: "dwarf",
		4: "nightelf",
		5: "scourge",
		6: "tauren",
		7: "gnome",
		8: "troll",
		10: "bloodelf",
		11: "draenei",
	};
	public static classNames = {
		1: "warrior",
		2: "paladin",
		3: "hunter",
		4: "rogue",
		5: "priest",
		6: "deathknight",
		7: "shaman",
		8: "mage",
		9: "warlock",
		11: "druid",
	};

	public static getFactionFromRaceId(race: number): EFaction {
		return [1, 3, 4, 7, 11].includes(race) ? EFaction.Alliance : EFaction.Horde;
	}

	public static makeEmblemObject(
		obj: {
			background: number;
			emblemStyle: number;
			emblemColor: number;
			borderStyle: number;
			borderColor: number;
		},
		padWithZeroes = true,
	): IEmblem {
		const padLength = padWithZeroes ? 2 : 0;
		return {
			icon: obj.emblemStyle.toString().padStart(padLength, "0"),
			iconColor: obj.emblemColor.toString().padStart(padLength, "0"),
			border: obj.borderStyle.toString().padStart(padLength, "0"),
			borderColor: obj.borderColor.toString().padStart(padLength, "0"),
			background: obj.background.toString().padStart(padLength, "0"),
		};
	}

	public static getBotSqlParts(enabled: boolean, authDb: string, botsDb: string, prefix: string) {
		if (!enabled) {
			return { joins: [], isBotExpr: "0" };
		}
		const joins: { table1: string; column1: string; table2: string; column2: string; database2: string; kind: "LEFT" }[] = [],
			conds: string[] = [];
		if (prefix && prefix.trim() !== "") {
			joins.push({ table1: "characters", column1: "account", table2: "account", column2: "id", database2: authDb, kind: "LEFT" });
			conds.push(`\`account\`.\`username\` LIKE ${mysql.escape(`${prefix.trim()}%`)}`);
		}
		if (botsDb && botsDb.trim() !== "") {
			joins.push({
				table1: "characters",
				column1: "account",
				table2: "playerbots_account_type",
				column2: "account_id",
				database2: botsDb.trim(),
				kind: "LEFT",
			});
			conds.push("COALESCE(`playerbots_account_type`.`account_type`, 0) > 0");
		}
		return { joins, isBotExpr: conds.length > 0 ? `(${conds.join(" OR ")})` : "0" };
	}
}
