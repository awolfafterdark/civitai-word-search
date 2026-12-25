# Civitai word search

Search Civitai images, videos and models by **every word you type**. It runs entirely in your browser: no key, no account and no server.

**[Open the search](https://awolfafterdark.github.io/civitai-word-search/)**

It shows every rating, adult content included, unless you pick ratings in Filters.

## Why this exists

Civitai's own search has trouble with searches of more than one word.

**Model search follows the first word.** These are the first 100 results Civitai's public API returned on December 25, 2026, counted by which words appear anywhere in each model's name, tags, trigger words or description:

| Search | Results | cow | taur | udder |
| --- | --- | --- | --- | --- |
| cow taur udder | 100 | 100 | 3 | 8 |
| taur cow udder | 100 | 5 | 100 | 2 |
| udder cow taur | 17 | 12 | 0 | 17 |

That fits the default behavior of Meilisearch, the search engine in Civitai's code: when too few results have every word, it [drops words from the end of the search](https://www.meilisearch.com/docs/capabilities/full_text_search/how_to/use_matching_strategy).

**Image search stopped matching words.** The old index looked in the prompt, tags and username. It was [retired in September 2026](https://github.com/civitai/civitai/commit/48f5191d6). Its replacement, [merged in November](https://github.com/civitai/civitai/pull/8018), compares your words with what a picture looks like. That is good for describing a scene, but a rare word can turn into its nearest common idea.

## What this does instead

- Every word counts the same, in any order.
- Results with all your words come first, and each one shows which words it matched.
- Quotes keep a phrase together: `"cow taur"`.
- You can leave words out, and filter by rating, base model, model type and date.
- Each result shows its prompt, settings, trigger words and the models used, when the creator shared them.
- What it finds is saved in your browser, so repeat searches are faster.

## How it works

1. Your words are matched to Civitai tags and models through the public API.
2. Images from those tags and models are collected.
3. Every word is checked against each image's prompt, tags and models, or each model's name, trigger words, tags and description.

## Limits

- An image with no matching tag, model or prompt can't be found.
- The first search for something new can take a while. **Look deeper on Civitai** collects more.
- Civitai limits how fast anyone can ask. If part of a search fails, wait a minute and search again.
- Searches with words about children only return safe-rated results.
- If Civitai changes its public API, this may stop working until it is updated.

## Run your own copy

It is a static site, so any web host works. To try it locally:

```
python3 -m http.server 8000
```

Then open `http://localhost:8000`. To refresh the built-in tag list, run `node tools/build-data.mjs`.

## Privacy

There is no tracking and no server behind this page. Searches go from your browser to Civitai, and images load from Civitai. Recent searches and saved results stay in your browser until you clear them.

Unofficial, and not connected to Civitai. MIT license.
