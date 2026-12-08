# coupons-worker

Βρίσκει κουπόνια και προσφορές σε ελληνικά καταστήματα και τα ανεβάζει στον sync server
(`POST /v1/coupons`). Οι εφαρμογές (web/iOS) τα κατεβάζουν από το `GET /v1/coupons` και
δείχνουν πρώτα όσα αφορούν μαγαζιά όπου ψωνίζεις. Η αντιστοίχιση γίνεται στη συσκευή, οπότε
ο server δεν μαθαίνει ποτέ πού ψωνίζεις.

Τρέχει στον Windows PC του σπιτιού (`ssh winpc`, φάκελος `D:\coupon-worker`), ώστε το scraping
να γίνεται από τη σύνδεση Starlink και όχι από τον VPS.

- Κάθε πηγή ανοίγει σε πραγματικό Chromium (Playwright): αποδοχή cookies, scroll, τυχαίες
  παύσεις και τυχαία σειρά επισκέψεων.
- Το κείμενο κάθε σελίδας το διαβάζει το Gemini και επιστρέφει δομημένες προσφορές. Για μια
  νέα πηγή αρκεί το URL της, χωρίς selectors ανά site.
- Αν μια πηγή αποτύχει, μένουν οι προσφορές της από την τελευταία επιτυχημένη εκτέλεση (έως 3 ημέρες).
- Οι ληγμένες προσφορές αφαιρούνται.
- Το δωρεάν Gemini έχει μικρό ημερήσιο όριο ανά μοντέλο. Γι' αυτό πολλές σελίδες μπαίνουν σε
  ένα αίτημα (περίπου 5–6 αιτήματα ανά εκτέλεση) και το `maxRequestsPerDay` του config δεν
  ξεπερνιέται ποτέ. Το μοντέλο (`gemini-3.5-flash-lite`) είναι διαφορετικό από αυτό των
  θερμίδων (`gemini-3.6-flash`), οπότε τα κουπόνια δεν τρώνε το όριο της φωτογραφίας.

## Εγκατάσταση (μία φορά, ως Administrator)

```
copy config.example.json config.json   (συμπλήρωσε pushToken = COUPONS_TOKEN του server, geminiKey)
powershell -ExecutionPolicy Bypass -File install.ps1
```

Δημιουργεί την εργασία **Oikonomika coupons** στο Task Scheduler: τρέχει κάθε 12 ώρες (07:00 και
19:00) και 5 λεπτά μετά την εκκίνηση του PC, ως SYSTEM. Logs: `logs\`.

## Κατηγορίες και πηγές

Όλα βρίσκονται στο `sources.json`. Μπορείς να το επεξεργαστείς ή να χρησιμοποιήσεις:

```
node manage.mjs list
node manage.mjs add plaisio electronics https://www.plaisio.gr/prosfores "Πλαίσιο"
node manage.mjs category pets "Κατοικίδια" 🐾
node manage.mjs disable shell
node manage.mjs test plaisio        (δοκιμή μίας πηγής, χωρίς ανέβασμα)
```

Χειροκίνητη εκτέλεση: `schtasks /run /tn "Oikonomika coupons"`.
