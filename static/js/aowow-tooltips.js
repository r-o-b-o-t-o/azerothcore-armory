window.aowow_tooltips = Object.assign({ renamelinks: true, colorlinks: true }, window.aowow_tooltips || {});

(function () {
	const classMap = {
		warrior: [1, "Warrior"],
		paladin: [2, "Paladin"],
		hunter: [3, "Hunter"],
		rogue: [4, "Rogue"],
		priest: [5, "Priest"],
		deathknight: [6, "Death Knight"],
		shaman: [7, "Shaman"],
		mage: [8, "Mage"],
		warlock: [9, "Warlock"],
		druid: [11, "Druid"],
	};
	const raceMap = {
		human: [1, "Human"],
		orc: [2, "Orc"],
		dwarf: [3, "Dwarf"],
		nightelf: [4, "Night Elf"],
		scourge: [5, "Undead"],
		tauren: [6, "Tauren"],
		gnome: [7, "Gnome"],
		troll: [8, "Troll"],
		bloodelf: [10, "Blood Elf"],
		draenei: [11, "Draenei"],
	};

	const aowowBaseUrl = () => {
		if (typeof handlebarsData !== "undefined" && handlebarsData.aowow) {
			return String(handlebarsData.aowow).replace(/\/$/, "");
		}
		return "";
	};

	window.armoryRenderClassIcon = function (cls) {
		const baseUrl = aowowBaseUrl();
		const info = classMap[cls];
		const img = `<img src="${baseUrl}/static/images/wow/icons/medium/class_${cls}.jpg" alt="${info ? info[1] : cls}">`;
		return info ? `<a href="${baseUrl}/?class=${info[0]}" title="${info[1]}" target="_blank" rel="noopener noreferrer">${img}</a>` : img;
	};

	window.armoryRenderRaceIcon = function (raceGender) {
		const baseUrl = aowowBaseUrl();
		const raceKey = String(raceGender).split("_")[0];
		const info = raceMap[raceKey];
		const img = `<img src="${baseUrl}/static/images/wow/icons/medium/race_${raceGender}.jpg" alt="${info ? info[1] : raceGender}">`;
		return info ? `<a href="${baseUrl}/?race=${info[0]}" title="${info[1]}" target="_blank" rel="noopener noreferrer">${img}</a>` : img;
	};

	window.armoryRefreshTooltips = function () {
		try {
			window.$WowheadPower?.refreshLinks?.();
		} catch (e) {
			// Tooltips are optional; never let them break the page.
		}
	};
})();
