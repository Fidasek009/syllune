// The package ships data-index.json, not Spellophone's manifest.json.
export function speechDataFetch(directory: URL, fetchImpl: typeof fetch = fetch): typeof fetch {
	const inventory = new URL("manifest.json", directory).href
	const packagedInventory = new URL("data-index.json", directory)
	return new Proxy(fetchImpl, {
		apply(target, receiver, args: Parameters<typeof fetch>) {
			const [input, init] = args
			const url = input instanceof Request ? input.url : String(input)
			if (url !== inventory) return target.apply(receiver, args)
			const renamed = input instanceof Request ? new Request(packagedInventory, input) : packagedInventory
			return target.apply(receiver, [renamed, init])
		},
	})
}
