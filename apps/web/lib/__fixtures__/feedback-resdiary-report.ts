// Trimmed verbatim rows from the real ResDiary feedback report export
// (FeedbackReportDetailsReport_AkaranaEatery_*.csv, #576) - exact 7 headers,
// Anonymous/FirstName/FullName rows, double-space names and multi-line quoted
// comments. Kept under 10 rows; mock_data/ is gitignored.

export const RESDIARY_REPORT_FIXTURE = `Venue Name,Visit Date/Time,Customer Name,Review Date/Time,Review Comments,Ratings,Display Name
Akarana Eatery,2026-01-03T12:00:00,Joy Diamond,2026-01-03T09:26:22,"Love coming to Akarana Eatery, great food, great service, great views, will definitely be back again and recommend to my friends. ","Likely To Recommend Rating: 5, Food And Drink Rating: 5, Atmosphere Rating: 5, Service: 5, Value For Money Rating: 5",Anonymous
Akarana Eatery,2026-01-06T12:15:00,Estelle  Swan,2026-01-07T23:03:47,"A lovely lunch, great to be close to the sea.","Likely To Recommend Rating: 5, Food And Drink Rating: 5, Atmosphere Rating: 5, Service: 5, Value For Money Rating: 5",Anonymous
Akarana Eatery,2026-01-07T11:00:00,Rowena Dunn,2026-01-07T07:32:26,"The food, service and venue is always a vibe. I always enjoy coming for coffee, or brunch or lunch, always satisfied and happy afterwards.  Looking forward to next time and perhaps introducing another friend to the eatery.","Likely To Recommend Rating: 5, Food And Drink Rating: 5, Atmosphere Rating: 5, Service: 5, Value For Money Rating: 4",FirstName
Akarana Eatery,2026-01-11T09:00:00,Jill Blundell,2026-01-11T17:48:22,"Excellent site and service
Happy to recommend to all","Likely To Recommend Rating: 5, Food And Drink Rating: 5, Atmosphere Rating: 5, Service: 5, Value For Money Rating: 5",FirstName
Akarana Eatery,2026-01-11T12:00:00,"Christine  Scott ",2026-01-11T07:23:38,"Lovely position but service slow   Very accommodating for children. Food was average. ","Likely To Recommend Rating: 3, Food And Drink Rating: 3, Atmosphere Rating: 5, Service: 3, Value For Money Rating: 3",Anonymous
Akarana Eatery,2026-01-16T12:15:00,Glenys MILNE,2026-01-16T22:27:05,"Great service. Friendly staff. Plenty of beautifully cooked delicious good.
(Too much oil on top of risotto and on salmon though that wasnt necassary)

I think if you had a white tablecloth, it would be ten out of ten.","Likely To Recommend Rating: 5, Food And Drink Rating: 5, Atmosphere Rating: 4, Service: 5, Value For Money Rating: 5",FirstName
Akarana Eatery,2026-01-26T13:00:00,jacki richardson,2026-01-28T21:08:30,"We returned after a previous poor experience. Unfortunately this time did not change our opinion as our order was never placed and only after querying, more than an hour later, where our food was, was this rectified. There appears to be enough staff but no management. The food, when it arrived, was good. We didn't have to pay so an attempt at service recovery but it shouldn't  happen. Such a shame when location is great. ","Likely To Recommend Rating: 1, Food And Drink Rating: 4, Atmosphere Rating: 4, Service: 1, Value For Money Rating: 3",FirstName
Akarana Eatery,2026-01-26T13:15:00,David Shieff,2026-01-26T08:18:40,"Friendly, professional service but long wait for food to be served. Waldorf salad was indifferent. Prefer unsmoked chicken with more taste. ","Likely To Recommend Rating: 4, Food And Drink Rating: 3, Atmosphere Rating: 3, Service: 4, Value For Money Rating: 3",FirstName
Akarana Eatery,2026-02-01T12:45:00,David Smith,2026-02-01T10:35:37,"Aucklands hidden treasure, lovely outlook and friendly staff. Our go to for an early coffee or lovely lunch.","Likely To Recommend Rating: 5, Food And Drink Rating: 5, Atmosphere Rating: 5, Service: 5, Value For Money Rating: 5",FullName
Akarana Eatery,2026-03-28T19:00:00,Lynette McManemin,2026-03-31T00:45:40,"After a very long wait, no one came to take our order so I had to ask one of the staff if someone could come and take our order.   Only then did someone come for our drink and meal orders.     The time between ordering and serving our meals was very good.   Nice location with lovely outlook","Likely To Recommend Rating: 3, Food And Drink Rating: 4, Atmosphere Rating: 4, Service: 1, Value For Money Rating: 4",FullName`

export const RESDIARY_REPORT_HEADER =
  'Venue Name,Visit Date/Time,Customer Name,Review Date/Time,Review Comments,Ratings,Display Name'
