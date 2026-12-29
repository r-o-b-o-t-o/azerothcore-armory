import fetch from "node-fetch";

// Inventory types that the viewer loads from meta/armor/{type}/, the others are loaded from meta/item/
const ArmorInventoryTypes = [1, 3, 4, 5, 6, 7, 8, 9, 10, 16, 19, 20];

export class ExternalItemModels {
	private available: { [path: string]: Promise<boolean> } = {};

	public async isAvailable(dataUrl: string, inventoryType: number, displayId: number): Promise<boolean> {
		const directory = ArmorInventoryTypes.includes(inventoryType) ? `armor/${inventoryType}` : "item";
		const path = `meta/${directory}/${displayId}.json`;

		if (this.available[path] === undefined) {
			const request = this.fetchAvailability(dataUrl + path);
			this.available[path] = request;
			// Failures are kept for a minute, otherwise every page view waits for the timeout while the host is down
			request.catch(() => setTimeout(() => delete this.available[path], 60 * 1000));
		}
		return this.available[path];
	}

	private async fetchAvailability(url: string): Promise<boolean> {
		const response = await fetch(url, { method: "HEAD", timeout: 5000 });
		if (!response.ok && response.status !== 404) {
			throw new Error(`${url} returned status ${response.status}`);
		}
		return response.ok;
	}
}
