# Depot chart — concept

`/finance/depot` is where the owner reads a price chart next to his own trades. It replaces the habit of keeping the chart in TradingView
and marking buys and sells by hand: the market store, the depot and the hand-kept orders of the vault (`~/SourceRoot/finances`, contract
`docs/service.md` §Chart routes) are all served, so the page reads them in instead of asking him to draw them. Behind the finance gate like
its siblings; the market routes (bars, lists, search, series) answer while the vault is locked, the depot and drawing routes need it open.

## Question and decision

- **Question:** where is this instrument against what I paid, what I have waiting at the bank, and the levels I drew?
- **Decision:** wait, add to the position, or move an order. Nothing on the page places, changes or deletes an order at the bank:
  ING has no interface for orders, so the open orders are typed in here and closed here by hand.

## Layout

| Region           | Content                                                                                                                                                                                                                                                                                                                                                                                                            | Narrow (390 px)                                                                       |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------- |
| Sidebar and tabs | Moved: the tabs across the page, the kind-grouped sidebar, the search and add flow and the three views are specified in `depot-page.md`                                                                                                                                                                                                                                                                            | Two columns above the chart; see `depot-page.md`                                      |
| Chart card       | Candles over an optional turnover pane; in the header the live price with its status, the all-time high (value, day) and the price's distance from it; the interval switch and one drawing toolbar (horizontal line, vertical line, price range; the three colours while a line tool is armed, delete while a selection has no editor); under the chart the timeframes (1M to Max) on the left, "Compare with…" with its chip, Log, Volume and Beschriftung on the right | Same card; the interval switch is the shell's select form, the toolbar wraps under it |
| Line editor      | A small panel floating over the top of the chart while one line is selected: its colours, its label, for a horizontal line its exact price, delete                                                                                                                                                                                                                                                                 | Same, wrapped to two rows                                                             |
| Index entry      | An index (or any stored series) added to a list opens as the chart card: candles from its first stored day where the series has real bars, a line with a hint where it has closes only; Where an ETF on the lists tracks it, the chart carries that ETF's orders and trades and Details shows its depot (see "Index entries" below); otherwise no position, trades or orders                                       | Same card                                                                             |
| Position strip   | Quantity, value, FIFO cost, unrealised gain                                                                                                                                                                                                                                                                                                                                                                        | Two by two                                                                            |
| Trades           | The instrument's trades, newest first                                                                                                                                                                                                                                                                                                                                                                              | Card list                                                                             |
| Open orders      | The hand-kept orders, an add form, close as executed, cancelled or expired                                                                                                                                                                                                                                                                                                                                         | Card list                                                                             |

The chart loads every stored bar of the instrument at once (the service answers up to 20,000; Bitcoin has about 5,500 daily bars since 2011) and
the **timeframes only move the view**: 1M, 3M, 6M, 1Y, 5Y and Max set the visible range, a drag scrolls and the wheel or a pinch zooms. Which button is
lit is read off the chart, so a zoom to something else lights none. It opens on the last year at the day interval; week and month open on 252 bars
(a year of trading days), so the candles are about as wide as at day and the distance between two bars does not jump when the interval changes. A
timeframe that would hold fewer than six bars at the interval (one month of week bars) is disabled. The page-bar range filter is gone from the chart; it
remains only for the index card. The market store has no intraday, so there is no minute or hour interval.

On a wide container the chart view fills the viewport under the page bar: the page body takes `--basalt-main-content-h` (never under 36 rem, then the page scrolls), the tabs what they need, the sidebar scrolls inside its column and the chart card hands what is left to the chart, so nothing scrolls at 1440 × 900 and the chart follows the window. A card is never under 30 rem, which keeps the Bitcoin page (its CBBI panel sits under the chart) at a readable chart and lets that page scroll. A narrow container (a phone) keeps a fixed height (26 rem, 44 rem from 480 px of card width); the other views take their own height.

## The live layer and the ING view

The owner set a VGLA order against yesterday's close, 3 % off ING's live quote (2026-11-26). ING Direkthandel is the price his orders meet, so the
page reads it live (finances `docs/service.md` §Chart routes: `market/quote`, `candles?today=1`; logic in `lib/depot-live.ts`).

- **Polling.** The quote route is asked for the charted instrument, the active tab's rows and the instruments an order can be for, batched, every
  60 s while any session of the batch is not closed and the tab is visible. All closed: once more at the next open, after 15 minutes at the latest
  (Direkthandel's pre-market starts before the regular open the quote names); a series is never asked again. A tab coming back asks at once.
  The open orders are read on the same schedule, so a fill met while the page is open shows (the service looks for it when they are read).
- **The history is read once** (`today=1`, kept an hour). The running candle is a five-bar tail (`today=1&limit=5`) in the chart's interval,
  on the same schedule: the service folds the day into a week or month, and the merged history's running day is Direkthandel's. The chart takes the
  changed bar with `series.update`, so zoom and view stay; the candle is drawn like any other.
- **Header.** The live price leads, before the all-time high so the high is never read as the price: last price, change against the previous
  close, a status (`live`, `15 Min. verzögert`, `vorbörslich (venue)`, `nachbörslich (venue)`, `Börse geschlossen · Schluss 17:30`, `Kein
  Live-Kurs`) with the as-of time on hover or tap; a coin's hover says its day starts at 00:00 UTC. A euro line's price and its running day are Direkthandel's; where the
  running candle is a delayed one (ING failing), the header says `Kerze 15 Min. verzögert` beside it. A US stock's dollar chart reads its US listing.
- **No bid or ask on the chart** (owner feedback 2026-11-26: the Geld and Brief lines were not wanted).
- **Order lines** end in how far the order's price is from ING Direkthandel's price now (`Kauf Limit 4,21 € · −0,4 %`), only while that price
  is ING's and current. An order the market's prices have met says so instead (`Kauf Limit 4,21 € · vermutlich ausgeführt`).
- **Order form.** A limit starts at the ask (buy) or the bid (sell), set once per instrument, side and type, never while he looks at it and never over a
  typed price; the spread stands under it.
- **One merged history, no venue switch** (owner, 2026-11-26: he trades at ING Direkthandel only). A euro line is asked without `mic`: finances
  serves ING Direkthandel's days with Xetra before the first of them (`seam`) and where ING lacks one, each bar with its `venue`, volume
  Xetra's throughout (finances `docs/market.md` §Merged history). The title names ING Direkthandel and the readout names each bar's source
  (`ING Direkthandel`, `Xetra · before ING Direkthandel (23.02.2026)`, `Xetra`, or `Xetra and ING Direkthandel` on a week or month of both).
- **Sidebar and Board** show the live price and day change of the euro line. While a row's day is running the Board counts week, month, YTD, 1Y and
  the distance from the high again with the live price (from its newest 400 bars, read once) and marks the row with the status under its price.
- **No old quote reads as live.** When a refresh fails or is paused, the price stays with its time under `Kein Live-Kurs`: no order distance, no prefilled limit.
- **Pushed prices.** While the tab is visible one `market/stream` (server-sent events, `mic=XETR`, at most 50 symbols: the charted listing,
  the order choices, then the rows) lies over the polled quotes (`lib/depot-stream.ts`, reader `api/stream.ts`: a `fetch` body, because
  `EventSource` cannot send the bearer header). A symbol the stream calls live takes its price, bid, ask and time from the push, at most once a
  second, with the change counted against the polled previous close: header, order distances, sidebar, Board and the order
  form. Polling stays as it was and stays the base: it alone has the previous close, the session and the running day, so the candle moves with the
  poll, not the push. A push is left out for a dollar listing, a closed or stale quote, a quote from another venue, another German day than the
  polled one, or one older than the polled quote. ING rounds the pushed figures to three decimals, so a figure that only rounds the polled
  one keeps the polled digits. A silent connection is given up after 45 s and a broken one reopened (10 s, longer while it
  keeps failing).

## What is not booked yet

His executed order did not show (owner feedback 2026-11-26): a fill is on the chart before its booking. Two things are drawn as **hollow
arrows** at their price, apart from the booked trades of the same bar (`components/depot-hollow-markers.ts`, a series primitive: the library
has solid markers only):

- **An open order with `fill_state: likely_filled`**, on its `fill_day` at `fill_price`. It is market data, never a bank confirmation. Its card
  says `vermutlich ausgeführt`; a click on the marker pins the card, whose button **Als ausgeführt markieren** closes the order as executed
  (nothing is sent to ING). The Details table says the same beside the order.
- **A provisional trade** (`provisional: true`), until the booked trade replaces it. Its card says it is not booked yet; Details marks it.

An order closed by hand leaves the chart until its booking arrives: finances records a provisional trade only from the holdings or ING's
order book. A coin chart shows no order fill (its orders are an ETP's, at another price).

## Removed controls

The owner asked for fewer controls (2026-11-26). Kept as he uses them: interval, timeframes, Log, Volume, comparison, drawing, Beschriftung,
currency. Gone:

- the Xetra / ING Direkthandel venue switch, with its "only n stored days" line;
- the Geld and Brief price lines;
- the drawing toolbar's Pointer button (a tool puts itself away);
- the idle colour swatches and the idle delete button (both show only when they apply).

## Index entries and their ETFs

An index cannot be held, but the owner follows the long index series and buys the young ETF that tracks it (owner feedback 2026-11-26: an order on the ETF could not be recorded from the index entry). The tracking ETFs of a series are the watchlist rows whose `index` is its id (`lib/depot-tracking.ts`).

- **Details** shows a position strip per tracking ETF, their trades and their open orders (an Instrument column when there are several) and the all-time statistics when there is exactly one. "Add order" opens the form with an ETF select, the held one (else the first) preselected; the order is kept on the ETF's ISIN.
- **Chart** draws those open orders and trade markers at the equivalent index level: the ETF price × (index close ÷ ETF close in euros), on the latest day both have a close, the index close in the chart's currency. A line therefore sits as far from the index close as the limit is from the ETF close. The label keeps the ETF's own price ("Kauf Limit 4,21 €", with its distance from ING's price, plus the ETF's name when there are several). A marker sits at that level instead of above or below its bar; the same one factor is used for old trades, so a price index and an accumulating fund drift apart by the dividends over years.

## Currency

A chart that is natively in dollars (a US stock on its US listing, a dollar index, Bitcoin) has a **USD / EUR** switch under it, remembered per instrument on this device (`depot-view`). Every chart opens in dollars.

- **EUR** converts each day bar at the ECB `eur-usd` value of its day (the latest earlier day on a gap; a bar before the first rate is left out). Week and month candles are built in the page from the converted days, so each open and close carries its own day's rate (`lib/depot-currency.ts`). The axis, readout, header, all-time high and labels follow; the sidebar and the Board stay in the instrument's currency.
- An order is a euro price, so a US stock's line on the euro chart sits at the typed limit and its average cost is the euro cost.
- **Drawings stay stored in the instrument's own currency**: a euro view shows them at the latest rate and divides by it on save, so no stored document changes meaning and the toggle never moves a line.
- The order form takes the price in euros (ING trades in euros) and, for a dollar chart, shows the dollar equivalent at the latest rate.

## Encodings

| Data          | Encoding                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | Why                                                                                                                                                                                                                                                                                                     |
| ------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Price         | Candles, up `VX.status.good`, down `VX.status.bad`. A switch makes the price scale logarithmic                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | Direction is the signal. Text-grade status inks, not the fill-only `excellent`. A log scale keeps a coin's decade of growth readable; it opens on for coins and is remembered per instrument on this device                                                                                             |
| Turnover      | Histogram in its own pane below, the candle's colour at 45 %; a switch hides it. Off by default for coins and indices and where the instrument has no turnover (the switch is then disabled)                                                                                                                                                                                                                                                                                                                                                                     | Same hue per bar so the two panes read together; faint so it never competes                                                                                                                                                                                                                             |
| Index history | Before an ETF's first bar, the index it tracks as candles in the same candlestick series as the ETF's own bars (the index's own open, high, low and close, converted and scaled to meet the ETF's first close): the same up and down hues at 65 % opacity, per-bar colours with the outline in the same colour, so they read as the same kind of mark, clearly readable, and still as borrowed; the readout names it "Index, scaled to the ETF price"; a small dot marker without text sits on the first own bar, and the readout says "ETF launch" for that bar | Real OHLC bars, so candles (owner feedback 2026-11-25: TradingView shows candles); the fade says they are another source and the missing turnover pane is the only gap. Price level only: the index has no dividends, so an accumulating fund's real history is a little higher (the info text says so) |
| Own trades    | Marker on the candle of the booking day (week, month: of the bar that holds it), twice the library's default size: buy a green arrow below the bar, sell a red arrow above, a count beside it when a bar holds several of that side; a circle where every quantity is estimated                                                                                                                                                                                                                                                                                  | The arrow is the owner's own TradingView habit. Estimated is a different shape, not a different hue: colour stays the side. One marker per bar and side, so a savings plan never piles up arrows                                                                                                        |
| Trade card    | On hover over a marker, or pinned by a click or tap on its bar: a card per trade with day, side, units (≈ when estimated), price (the dollar price too on a dollar chart), amount, fee and, for a sale, the realised gain in the good or bad tone; four trades at most, then "+ n more"                                                                                                                                                                                                                                                                          | The marker only says that something happened; the numbers are the reason to look. A tap pins the card because a phone has no hover; the next click on a bar without a trade puts it away                                                                                                                |
| Average cost  | Solid ink line with its value on the axis; in dollars (from the dollar price of the buys) on a dollar chart                                                                                                                                                                                                                                                                                                                                                                                                                                                      | Data, so neutral; the one reference every other price is read against. The accent is kept for what the owner draws                                                                                                                                                                                      |
| Open orders   | Dashed line at the limit or stop, the side's colour, titled "Verkauf Limit 182 € · +1,1 %" (the distance from ING's price now), or "… · vermutlich ausgeführt" at the left edge of the plot, above the line (the axis keeps the price); on a US stock charted in dollars at the euro price times the latest ECB rate, titled with both ("Verkauf Limit 213 € (238,56 $)"); the scale stretches to hold a line within half to double the last close                                                                                                                                                                      | Dashed = not filled; a market order has no price and so no line. A coin charted as its ETP's row has no order line: the ETP's price is not the coin's. A locked vault (423) draws none and shows no error                                                                                               |
| Index         | A line in the accent over the whole stored history (daily levels, back to 1998-12-31 for ACWI IMI, World and Europe); logarithmic over "Everything", linear over a range; the latest level and the change over the range as facts                                                                                                                                                                                                                                                                                                                                | One series, so one hue (`FINANCE_INDEX.index`, the accent): a log axis keeps 28 years readable, as equal steps are equal percentages                                                                                                                                                                    |
| Comparison    | The chosen index as a line on the chart's own price scale, which turns to percent: the candles (the spliced index part and the ETF's own bars as one series) and the line both start at 0 % at the first visible bar and again after every timeframe, zoom or scroll. The index is the neutral ink, its name on the axis; a chip names it with its change over the visible range and the instrument's own                                                                                                                                                        | Instrument and index are two kinds of thing: the subject keeps its candles, the reference is the neutral line. The index is a net return, so a distributing fund's gap is partly its payouts                                                                                                            |
| Drawn lines   | Horizontal and vertical lines in one of three colours: blue (the accent, default), green for a buy level, red for a sell level or a resistance; an optional label on the line (up to 40 characters); a horizontal line's label sits at the left edge above the line, never over the newest candles. A price range stays the accent                                                                                                                                                                                                                               | Green and red are the side colours the markers and orders already use, so a level reads like what it stands for. The colour is stored as a role, not a hex, so the page paints it with the active scheme                                                                                                |

Colour comes only from `VX.*` tokens, read at runtime and re-read when the scheme flips (a canvas library cannot read `var()`);
no series entry in `series.ts`, no literal colour in the source. A drawing is stored with its colour role (`accent`, `buy`, `sell`); the page paints it again with the
active scheme's token at load and on every scheme change.

## Listings and currency

Bitcoin is read from its dollar listing (`BTC-USD`; the euro listing is not offered), and the USD / EUR switch converts it like any dollar chart. An instrument the watchlist says is charted as another listing (a Bitcoin ETP, `instruments` of the `BTC-USD` row) has no row of its own: the row is held when any of its instruments is, its trades come from
`depot/trades?isin=BTC-USD`, and the position strip sums them. A US stock with a stored US listing (`us_mic`) is read on that listing, in dollars unless switched to euros.
Trade markers sit on the candle of the booking day in either case; the trade card adds the dollar price (`price_usd`, the ECB rate of the booking day).
The position strip, the trades table's amounts and orders stay in euros. The table adds a dollar price column where a trade has one.

An Xetra ETF with a tracked index (`index` of its watchlist row, set with `fin market watch add --index`) is asked for with `splice=index`: the answer opens with the index's levels as flat,
flagged bars (`source: "index"`, no turnover), converted with the ECB rate and scaled by one factor to meet the ETF's first close. A week or month bar is an index bar when every day in it is one.

## The watchlist panel

Moved: the tabs, the sidebar, the search and add flow and the three views are specified in `depot-page.md`. This file keeps the chart.

## Comparison

"Compare with…" is a menu in the chart's bottom toolbar, beside Log and Volume; it names a stored index (`?cmp=`) and **is off by default**. The chosen index is drawn on the candles' own price scale, which switches to the library's percentage mode: each series is rebased to its first visible value, so the rebase follows the timeframe buttons, zoom and scroll with no code of ours, and 6M and 1Y read differently. There is no second area. Percent mode and the log scale exclude each other, so Log is disabled while comparing (its setting returns when the comparison is removed with the chip's x). The index is resampled to the chart's bar times (the last level on or before a bar, at most ten days old) so week and month charts keep their spacing. The chip measures the instrument over the span the index line covers (a young fund's spliced stretch counts); the spliced index bars and the fund's own bars are one candlestick series, so the library's rebase has one base (the first visible bar of the whole history) and the fund's candles continue from where the index ended instead of starting again at 0 % on their first bar.

The comparison exists because the index behind a young fund is not free: FTSE Global All Cap levels need an LSEG licence, so an ETF like VGLA (launched 2026-08) is read against MSCI ACWI IMI, which has the same size segments and about 63 % US weight, from 1998 on. The fund line is its close, so a distributing fund's payouts are not in it; the index line is a net return. The index is not the fund's own benchmark, so the gap is not tracking error. The spliced history in the chart is the fund's _tracked_ index (FTSE, price level); the comparison is the MSCI stand-in: two different questions. A comparison with another instrument is not offered; the URL field names the five stored indices.

## Numbers

German everywhere on the page (`lib/depot-number.ts`): a dot groups thousands, a comma opens the decimals, a minus is the real sign (−). A price has as many decimals as its size asks: none from 1.000 (`95.433`), two from 10 (`182,40`), three from 1 (`4,812`), four below. The price axis, the crosshair label, the readout, the header, the line labels (trailing zeros dropped: `182 €`), the drawings' own labels, the trade cards, the tables and the position strip use the same rules; the turnover axis reads `12 Mio.`. A percent has one decimal: `−18,3 %`, `+5,1 %`. Dates are `24.11.2026`.

## Header facts

The card header carries the **all-time high**: its value in the chart's currency, the day it was reached and, beside it, the distance from it of the live price (`−6,2 % now vs. high`) or, with the market closed or the quote not answering, of the last stored close (`last close vs. high`, never the running day's bar). The high is the greatest daily high of the instrument's own bars, the running day included (a spliced index does not count); on week and month charts the day bars are asked for separately, so the day is exact. It is read from the whole stored history, whatever the visible range.

## Drawings

- The package paints a drawing in its own blue while it is placed. `setDefaultStyleOverride` gives every tool the chosen colour before the first click, so the
  preview and the placed drawing look the same.
- **One toolbar.** Horizontal line, vertical line and price range are in the chart card's header; each has an icon and a tooltip naming it and what it marks ("Horizontal line: marks a price", "Vertical line: marks a day"). A tool is used once and the pointer comes back; a second click on it, or Escape, puts it away. The three colours show while a line tool is armed (a selected line has them in its editor), delete while the selection has no editor (a price range, several drawings).
- **Line editor.** Selecting one line (a click on it, or placing it) opens a small panel over the top of the chart with the colours, a label field (Enter or leaving the field applies, Escape puts the line's own back), for a horizontal line its price, and delete. The price is typed German: `150`, `150,5`, `95.000` and `95.000,5` all read; a dot that is followed by exactly three digits is a thousands separator, any other dot a decimal point. Enter or leaving the field moves the line and writes the price back with grouping; Escape restores it; text that is no price reverts. The move is saved like any edit.
- One JSON document per instrument, `{ v: 1, drawings: [...], foreign: [...], roles: { <id>: 'accent' | 'buy' | 'sell' } }`; the server never reads it. A document without `roles` (the first version) reads as all accent.
- Saved about 500 ms after the last change (flushed on instrument switch, unmount and when the tab hides); a failed save is
  reported and retried with the next change while the instrument stays open. Leaving it (or a vault lock that
  drops the page to the unlock screen) with a save pending and failing loses that last change: the document is not kept
  outside the page.
- An entry the package cannot read after an upgrade (no id back from `importJSON`) moves to `foreign`, is offered to the package again at
  every load and written back on every save: never dropped.
- Delete and Escape work on the chart and ignore the keys while a form field has focus.

## Pass criteria

1. Candles at day, week and month with about the same distance between bars; no minute or hour control; the page does not scroll sideways at 390 px.
2. The chart opens on the last year; 5Y and Max change only the view; Bitcoin on Max starts in 2011, on the log scale, without turnover; an ETF opens on the linear scale with turnover.
3. One marker per bar and side that holds a trade of the chart, with a count where it holds several; hovering it, or clicking its bar, shows the card with side, units, price, amount and fee (and the realised gain of a sale, the dollar price on a dollar chart).
4. An order added in the form is a labelled dashed line ("Kauf Limit 112 € · −9,0 %"), gone when closed; a US stock's hand-kept sell order is on its dollar chart, named in euros and dollars, inside the visible price range.
5. A red line with a label, a green line with a label and a blue vertical line survive a reload and show on a second device; a horizontal line set to a typed price keeps it.
6. The Bitcoin chart is in dollars and shows the ETP's trades as markers.
7. A young ETF's history opens with its index as labelled, lighter candles (weekly and monthly bars across the splice are candles too) and a launch marker (a small dot; its words are in the readout); the comparison is off until "Compare with…" asks for it. Chosen, the index is a line on a percent scale from 0 % at the left edge, 6M and 1Y read differently, and the chip's x removes it.
8. The tabs, the sidebar, the search and the add flow behave as `depot-page.md` says (no Indices tab; an index is an entry of a list).
9. Light and dark, desktop and 390 px, none with a literal colour; a drawing takes the active scheme's colour.
10. An index entry of a list charts from its first stored day: the FTSE index as candles, a closes-only series as a line with its hint.
11. Prices are German with the precision of their size (Bitcoin without decimals, a euro price with two or three); percentages read "−18,3 %"; the header names the all-time high with its day and distance.
12. The tools have tooltips, the colours show with an armed line tool, a selected line opens its editor, the pointer returns after one drawing, and a typed price accepts a comma and a thousands dot.
13. An index entry with a tracking ETF draws that ETF's open order and trades at the index level with the ETF's price in the label; Details shows its position and the order form preselects it.
14. A dollar chart switches to euros and back, remembers it, and a line drawn in euros is the same line in dollars.
15. While the market trades the price over the chart is live with its status, a US stock outside its hours reads "Börse geschlossen · Schluss 22:00", Bitcoin's hover names the 00:00 UTC day; a new price changes the candle in place without moving the view; there is no venue switch and no bid or ask, the title names ING Direkthandel and a bar's source is read on hover; the Board marks the rows read at the live price; the order form starts at the ask to buy and the bid to sell (shots `live`, `live-source`, `live-pushed`, `live-us-closed`, `live-btc`, `live-board`, `live-order`). The polling schedule and the in-place update are unit-tested (`lib/depot-live.test.ts`).
16. A likely filled order and a provisional trade are hollow arrows; the order's line and card say "vermutlich ausgeführt", and the card's button closes it as executed, which takes line and marker away (shots `fills`, `fill-card`).

`bun scripts/design-shot/depot.ts` also checks that the spliced history and the FTSE index (day and month bars) are candles, that the Board has a row for every entry of the default list, In depot (Bitcoin, which sits on no list, with its figures) and Crypto, that a pick keeps Details and Chart, and that the chart ends inside a 820 and a 1100 px high window, grows with it and leaves nothing to scroll (`fill-820`, `fill-1100`; `board`, `board-depot`, `index-candles-1mo`). It checks 1 to 5 and 7 to 12 (the opening view, the timeframes, the bar distance at the three intervals, Bitcoin on Max, the trade card by hover and by click, the three lines with their colours and labels in the stored document and after a reload, dollar charts and their trades, the spliced history and the comparison being off, the tabs and the search, rename and removal, the Indices tab, an index line back to 1998 and the comparison of a four-month-old fund with ACWI IMI) and writes the shots
(`index-max`, `compare-6m`, `compare-1y`, `compare-young`, `toolbar` with its tooltip, `line-editor`, `us-stock` with its order line, `spliced`, `compare-young-1w` (a weekly comparison over the whole history: one continuous splice, about 5 % free on the right after the load, the timeframe buttons and back), `labels-left` and `labels-hidden` (the order and cost labels at the left edge, and gone after "Beschriftung"), `trade-card`, `search`, `lists` as crops next to the page shots; day, week, Bitcoin in dollars and more on a wide light page) against synthetic data (it also checks the index entry: the tracking fund's order line and marker levels in dollars and euros, the remembered currency, Details with the order form preselecting the fund and its dollar note, and a dollar stock in euros with a typed line stored in dollars; shots `index-eur`, `index-details`, `index-order-modal`, `us-stock-eur`): a world ETF with a
16-month savings plan, partial sells and one estimated quantity, a US stock, a Bitcoin ETP, Bitcoin from 2011, a global all-cap fund with four months of history and a tracked index, two lists, a search catalogue, an in-memory stand-in for `fin serve`:
no vault, no personal data, so the images may be shared. `bun scripts/design-shot/depot.ts --serve` serves only the stand-in and the built app.

## Decisions

- **Direct `lightweight-charts`, outside basalt-ui's chart primitives.** basalt-ui's charts have no candlesticks, no markers bound to a bar and no
  drawing tools. Owner decision 2026-11-22, recorded in `DESIGN.md` §App deviations. `basalt/chart-engine-boundary` polices only `@visx` and
  `@tanstack/charts`, so no lint exception exists or is needed. Only `components/depot-chart.tsx` and its marker primitive `components/depot-hollow-markers.ts` import them.
- **The whole history is loaded, the timeframes are a view** (owner feedback 2026-11-24): a range filter that decided what was loaded hid the data the owner wanted to scroll to. The cost is one answer of at most a few hundred kilobytes per instrument; paging older bars on scroll was left out because no stored history comes near the 20,000-bar cap.
- **Log scale and turnover are remembered per instrument, on this device**, in a `createPersistedState` map keyed by ISIN (`lib/view-prefs.ts`) and not as store fields: a store declares its fields once, and the instruments are open-ended. Two buttons bind it, no filter or tab does (`basalt:depot-view` in localStorage, no vault data), with defaults by kind: a coin opens logarithmic; a coin, an index or an instrument with no turnover opens without the turnover pane.
- **The spliced history is lighter candles, not a line** (owner feedback 2026-11-25, replacing the line decision of 2026-11-24): the market store holds real daily open, high, low and close of the tracked FTSE index from 2013-03-01, so the bars are real. It is one candlestick series with the ETF's own bars (owner feedback 2026-11-26: a separate series is rebased to 0 % at its first bar in the percent scale, so the ETF's candles jumped back at the launch), the index part carrying per-bar colours at 65 % opacity; the price lines, markers and drawings sit on that one series. A series with closes only (`derived_from_close`) stays a line.
- **The chart fills the height; the picks keep the view; the Board lists the whole tab** (owner feedback 2026-11-25): see "Layout" above, and `depot-page.md` for the view and the Board.
- **Right margin, line labels, Beschriftung** (owner feedback 2026-11-26): every view (load, interval, timeframe button, instrument change) leaves about 5 % of the visible width empty right of the newest bar (the empty bars derive from the visible bar count, `rightMarginBars`). The order and cost titles are not the library's price-line titles (those sit at the right edge over the newest candles and cannot move): the lines carry no title and a series primitive writes it at the left edge, above the line, with a halo in the card colour. The toolbar toggle **Beschriftung** (the owner's word, kept German) hides the text labels of horizontal and vertical lines (own drawings, open orders, average cost) and is remembered for every instrument on this device (`depot-line-labels`); lines and axis prices stay, a hidden drawing label keeps its text in the document and is only painted clear.
- **UI text is English** like the rest of the page; the German wording of the owner's feedback ("Im Depot", "Vergleichen mit…") is "In depot" and "Compare with…". Only numbers and dates are German (and the toggle "Beschriftung", the owner's own word).
- **Comparison is the library's percentage scale** (owner feedback 2026-11-24: the old overlay card reacted to other controls and could not follow the timeframes). The price scale of the candles turns to percent while an index is chosen, so no code rebases anything and no second area exists; the cost is that Log is off while comparing.
- **An order's line is drawn in the chart's currency**, converted with the latest `eur-usd` value for a US stock with a stored US listing on its dollar chart; a coin's ETP orders stay off a coin chart.
- **Dollars stay the default** and the switch is remembered (2026-11-26): one click, no chart changes unasked, and Bitcoin in dollars stays the owner's preference.
- **The drawing package is pre-1.0 and pinned** (`lightweight-charts-drawing` 0.11.1; its API broke once between 0.1 and 0.2), hence the one
  component and the opaque document. A colour role lives beside the library's export, not inside it, so an upgrade cannot lose it.
- **Index lines use basalt's `Lines`, the candle chart stays direct.** A line over decades needs neither candles nor trade markers, so the charts rule applies (a series pair
  in `lib/series.ts`, `ChartCard`); the exception above covers only what basalt-ui cannot draw.
- **MSCI ACWI IMI stands in for FTSE Global All Cap** in the comparison, owner decision 2026-11-24: the FTSE daily levels are behind a licence, the MSCI series is in the store. The chart's own spliced history does use the FTSE price series, as the market store tracks it.
- **Indices are in the URL like instruments** (`?isin=<series id>`), so a link carries the view; `isin` allows 40 characters for it.
- **The TradingView attribution mark stays** (the library's licence asks for it).
- **The running candle comes from a small tail request, not from the quote** (2026-11-26): the service folds a day into its week or month, with the venue on the bar. A closed market is asked every 15 minutes at the most instead of never, so Direkthandel's early hours are seen.
- **German for what ING says** (2026-11-26, the owner's words): Kauf and Verkauf Limit or Stop, "vermutlich ausgeführt", "Als ausgeführt markieren", Geld and Brief in the order form, the status words. The rest of the page stays English.
- **No indicators, alerts or news.**
