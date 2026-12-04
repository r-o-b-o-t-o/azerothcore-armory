import * as express from "express";
import { encode } from "html-entities";
import { RowDataPacket } from "mysql2/promise";

import { Armory } from "../Armory";
import { IRealmConfig } from "../Config";
import { DataTablesSsp } from "../DataTablesSsp";
import { Utils, IEmblem, EFaction } from "../Utils";

interface IGuildRank {
	id: number;
	name: string;
}

interface IGuildData {
	id: number;
	name: string;
	leader: string;
	leaderIsBot: boolean;
	faction: EFaction;
	emblem: IEmblem;
	membersCount: number;
	membersCountExcludingBots: number;
	hasBots: boolean;
}

export class GuildController {
	private armory: Armory;

	public constructor(armory: Armory) {
		this.armory = armory;
	}

	public async guild(req: express.Request, res: express.Response, next: express.NextFunction): Promise<void> {
		const realmName = req.params.realm;
		const guildName = req.params.name;

		const realm = this.armory.getRealm(realmName);
		if (realm === undefined) {
			// Could not find realm
			return next(404);
		}

		const guildData = await this.getGuildData(realm, guildName);
		if (guildData === null) {
			// Could not find guild
			return next(404);
		}

		res.render("guild.hbs", {
			title: `Armory - ${guildName}`,
			realm: realm.name,
			...guildData,
			showBotToggle:
				this.armory.config.playerbotsModule &&
				Utils.isBotDetectionConfigured(this.armory.config.playerbotAccountPrefix, realm.playerbotsDatabase),
			hidePlayerbots: this.armory.config.hidePlayerbots,
		});
	}

	public async members(req: express.Request, res: express.Response, next: express.NextFunction): Promise<void> {
		const realmName = req.params.realm;
		const guildId = parseInt(req.params.guild);

		const realm = this.armory.getRealm(realmName);
		if (realm === undefined) {
			// Could not find realm
			return next(404);
		}

		if (isNaN(guildId) || !(await this.guildExists(realm, guildId))) {
			// Could not find guild
			return next(404);
		}

		const db = this.armory.getCharactersDb(realm.name);
		const charSet = await this.armory.getDatabaseCharset(realm.name);

		let ssp = new DataTablesSsp(req.query, db, "guild_member", "guid", [
			{ name: "name", table: "characters", collation: `${charSet}_general_ci` },
			{ name: "rank" },
			{ name: "level", table: "characters" },
			{ name: "class", table: "characters", formatter: (cls) => Utils.classNames[cls] },
			{ name: "race", table: "characters", formatter: (race, row) => `${Utils.raceNames[race]}_${row[6] === 0 ? "male" : "female"}` },
			{ name: "online", table: "characters", formatter: (online) => online === 1 },
		]);
		ssp.joins = [{ table1: "guild_member", column1: "guid", table2: "characters", column2: "guid", kind: "LEFT" }];
		ssp.extraDataColumns = ["`characters`.`gender`"];
		Utils.applyBotFilter(ssp, this.armory.config, realm, req.query.showBots);

		if (this.armory.config.hideGameMasters) {
			ssp.joins.push({
				table1: "characters",
				column1: "account",
				table2: "account_access",
				column2: "id",
				database2: realm.authDatabase,
				kind: "LEFT",
				where: `AND \`account_access\`.\`RealmID\` IN (-1, ${realm.realmId}) AND \`account_access\`.\`gmlevel\` > 0`,
			});
			ssp = ssp.where("`account_access`.`id` IS NULL");
		}

		const result = await ssp.where("`guildid` = ?", guildId).where("`deleteInfos_Account` IS NULL").run(this.armory.config.dbQueryTimeout);

		const ranks = await this.getGuildRanks(realm, guildId);
		const ranksObj: { [key: number]: string } = {};
		for (const rank of ranks) {
			ranksObj[rank.id] = encode(rank.name);
		}

		res.json({
			...result,
			ranks: ranksObj,
		});
	}

	private async getGuildData(realm: IRealmConfig, name: string): Promise<IGuildData> {
		const db = this.armory.getCharactersDb(realm.name);
		const botSql = Utils.getBotSqlParts(
			this.armory.config.playerbotsModule,
			realm.authDatabase,
			realm.playerbotsDatabase,
			this.armory.config.playerbotAccountPrefix,
		);
		const botJoins = botSql.joins
			.map((j) => {
				const db2 = j.database2 ? `\`${j.database2}\`.` : "";
				return `LEFT JOIN ${db2}\`${j.table2}\` ON ${db2}\`${j.table2}\`.\`${j.column2}\` = \`${j.table1}\`.\`${j.column1}\``;
			})
			.join("\n");

		let [rows] = await db.query({
			sql: `
				SELECT guildid, name, leaderguid, EmblemStyle AS emblemStyle, EmblemColor AS emblemColor, BorderStyle AS borderStyle, BorderColor AS borderColor, BackgroundColor AS background
				FROM guild WHERE name = ?
			`,
			values: [name],
			timeout: this.armory.config.dbQueryTimeout,
		});
		if ((rows as RowDataPacket[]).length === 0) {
			return null;
		}
		const guild = rows[0];

		[rows] = await db.query({
			sql: `
				SELECT \`characters\`.\`name\`, \`characters\`.\`race\`, ${botSql.isBotExpr} AS \`isBot\`
				FROM \`characters\`
				${botJoins}
				WHERE \`characters\`.\`guid\` = ?
			`,
			values: [guild.leaderguid],
			timeout: this.armory.config.dbQueryTimeout,
		});
		const leader = rows[0];

		[rows] = await db.query({
			sql: `
				SELECT COUNT(guid) AS \`count\` FROM guild_member
				WHERE guildid = ?
			`,
			values: [guild.guildid],
			timeout: this.armory.config.dbQueryTimeout,
		});
		const membersCount = rows[0].count;

		let membersCountExcludingBots = membersCount;
		if (botSql.isBotExpr !== "0") {
			[rows] = await db.query({
				sql: `
					SELECT COUNT(\`characters\`.\`guid\`) AS \`count\`
					FROM \`guild_member\`
					LEFT JOIN \`characters\` ON \`characters\`.\`guid\` = \`guild_member\`.\`guid\`
					${botJoins}
					WHERE \`guild_member\`.\`guildid\` = ? AND NOT ${botSql.isBotExpr}
				`,
				values: [guild.guildid],
				timeout: this.armory.config.dbQueryTimeout,
			});
			membersCountExcludingBots = rows[0].count;
		}

		return {
			id: guild.guildid,
			name: guild.name,
			leader: leader.name,
			leaderIsBot: this.armory.config.playerbotsModule && Boolean(leader.isBot),
			faction: Utils.getFactionFromRaceId(leader.race),
			emblem: Utils.makeEmblemObject(guild),
			membersCount,
			membersCountExcludingBots,
			hasBots: this.armory.config.playerbotsModule && membersCount > membersCountExcludingBots,
		};
	}

	private async getGuildId(realm: IRealmConfig, name: string): Promise<number> {
		const db = this.armory.getCharactersDb(realm.name);
		const [rows] = await db.query({
			sql: `
				SELECT guildid
				FROM guild WHERE name = ?
			`,
			values: [name],
			timeout: this.armory.config.dbQueryTimeout,
		});
		if ((rows as RowDataPacket[]).length === 0) {
			return null;
		}

		return rows[0].guildid;
	}

	private async guildExists(realm: IRealmConfig, id: number): Promise<boolean> {
		const db = this.armory.getCharactersDb(realm.name);
		const [rows] = await db.query({
			sql: `
				SELECT guildid
				FROM guild WHERE guildid
			`,
			values: [id],
			timeout: this.armory.config.dbQueryTimeout,
		});

		return (rows as RowDataPacket[]).length !== 0;
	}

	private async getGuildRanks(realm: IRealmConfig, id: number): Promise<IGuildRank[]> {
		const db = this.armory.getCharactersDb(realm.name);
		const [rows] = await db.query({
			sql: `
				SELECT rid AS id, rname AS name
				FROM guild_rank WHERE guildid = ?
			`,
			values: [id],
			timeout: this.armory.config.dbQueryTimeout,
		});

		return rows as IGuildRank[];
	}
}
