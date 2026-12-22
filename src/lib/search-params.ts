export type PageSearchParams = Promise<Record<string, string | string[] | undefined>>

/** 把页面的 searchParams 还原成 URLSearchParams，重复的参数全部保留 */
export async function searchParamsFrom(searchParams: PageSearchParams): Promise<URLSearchParams> {
  const sp = new URLSearchParams()
  for (const [key, value] of Object.entries(await searchParams)) {
    for (const item of [value].flat()) if (item !== undefined) sp.append(key, item)
  }
  return sp
}
