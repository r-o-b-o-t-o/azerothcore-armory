import * as fs from "fs";
const fsp = fs.promises;
import * as path from "path";

import fetch from "node-fetch";

export interface ICustomizationOptionData {
	Id: number;
	Name: string;
	Choices: { Id: number; OrderIndex: number }[];
}

export class CharacterCustomization {
	private data: { [key: number]: { [key: number]: unknown } };
	private externalOptions: { [modelId: number]: Promise<ICustomizationOptionData[]> } = {};

	public async loadData(): Promise<void> {
		this.data = {};
		const races = [1, 2, 3, 4, 5, 6, 7, 8, 10, 11];
		const genders = [0, 1];

		for (const race of races) {
			this.data[race] = {};

			for (const gender of genders) {
				const buffer = await fsp.readFile(path.join(process.cwd(), `data/meta/charactercustomization2/${race}_${gender}.json`));
				const customizationData = JSON.parse(buffer.toString());
				this.data[race][gender] = customizationData;
			}
		}
	}

	public getCharacterCustomizationData(race: number, gender: number): unknown {
		return this.data[race][gender];
	}

	public getExternalOptions(dataUrl: string, modelId: number): Promise<ICustomizationOptionData[]> {
		if (this.externalOptions[modelId] === undefined) {
			const request = this.fetchExternalOptions(dataUrl, modelId);
			this.externalOptions[modelId] = request;
			// Failures are kept for a minute, otherwise every page view waits for the timeout while the host is down
			request.catch(() => setTimeout(() => delete this.externalOptions[modelId], 60 * 1000));
		}
		return this.externalOptions[modelId];
	}

	private async fetchExternalOptions(dataUrl: string, modelId: number): Promise<ICustomizationOptionData[]> {
		const url = `${dataUrl}meta/charactercustomization/${modelId}.json`;
		const response = await fetch(url, { timeout: 5000 });
		if (!response.ok) {
			throw new Error(`${url} returned status ${response.status}`);
		}
		const options = (await response.json())?.Options;
		if (!Array.isArray(options)) {
			throw new Error(`${url} has no customization options`);
		}
		return options;
	}
}
