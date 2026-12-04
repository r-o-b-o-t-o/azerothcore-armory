import * as mysql from "mysql2";

import { IRealmConfig } from "./Config";
import { DataTablesSsp, IColumnJoin } from "./DataTablesSsp";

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

	public static getBotSqlParts(
		enabled: boolean,
		authDb: string,
		botsDb: string | undefined,
		prefix: string,
	): { joins: IColumnJoin[]; isBotExpr: string } {
		if (!enabled) {
			return { joins: [], isBotExpr: "0" };
		}

		const joins: IColumnJoin[] = [],
			conds: string[] = [];

		const trimmedPrefix = typeof prefix === "string" ? prefix.trim() : "";
		const trimmedAuthDb = typeof authDb === "string" ? authDb.trim() : "";
		if (trimmedPrefix !== "" && /^[A-Za-z0-9_-]+$/.test(trimmedPrefix) && /^[A-Za-z0-9_]+$/.test(trimmedAuthDb)) {
			joins.push({
				table1: "characters",
				column1: "account",
				table2: "account",
				column2: "id",
				database2: trimmedAuthDb,
				kind: "LEFT",
			});
			const escapedPrefix = trimmedPrefix.replace(/[\\%_]/g, "\\$&");
			conds.push(`COALESCE(\`account\`.\`username\`, '') LIKE ${mysql.escape(`${escapedPrefix}%`)}`);
		}

		const trimmedBotsDb = typeof botsDb === "string" ? botsDb.trim() : "";
		if (trimmedBotsDb !== "" && /^[A-Za-z0-9_]+$/.test(trimmedBotsDb)) {
			joins.push({
				table1: "characters",
				column1: "account",
				table2: "playerbots_account_type",
				column2: "account_id",
				database2: trimmedBotsDb,
				kind: "LEFT",
			});
			conds.push("COALESCE(`playerbots_account_type`.`account_type`, 0) > 0");
		}

		return { joins, isBotExpr: conds.length > 0 ? `COALESCE((${conds.join(" OR ")}), 0)` : "0" };
	}

	public static isBotDetectionConfigured(prefix: string, playerbotsDatabase?: string): boolean {
		const trimmedPrefix = typeof prefix === "string" ? prefix.trim() : "";
		const trimmedBotsDb = typeof playerbotsDatabase === "string" ? playerbotsDatabase.trim() : "";
		return (
			(trimmedPrefix !== "" && /^[A-Za-z0-9_-]+$/.test(trimmedPrefix)) || (trimmedBotsDb !== "" && /^[A-Za-z0-9_]+$/.test(trimmedBotsDb))
		);
	}

	public static applyBotFilter(
		ssp: DataTablesSsp,
		config: { playerbotsModule: boolean; hidePlayerbots: boolean; playerbotAccountPrefix: string },
		realm: IRealmConfig,
		showBotsQuery: unknown,
	): void {
		const botSql = Utils.getBotSqlParts(
			config.playerbotsModule,
			realm.authDatabase,
			realm.playerbotsDatabase,
			config.playerbotAccountPrefix,
		);
		ssp.extraDataColumns.push(`${botSql.isBotExpr} AS \`isBot\``);
		ssp.joins.push(...botSql.joins);

		const showBots = showBotsQuery === undefined ? config.hidePlayerbots === false : showBotsQuery === "1" || showBotsQuery === "true";
		if (config.playerbotsModule && !showBots && botSql.isBotExpr !== "0") {
			ssp.where(`NOT ${botSql.isBotExpr}`);
		}
	}
}
