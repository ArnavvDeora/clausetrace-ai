# Data policy

This policy describes how our team handles the data that our services collect, store and process. It applies to every engineer, to every environment that holds customer data, and to every vendor we share that data with. It is reviewed once a year, and whenever an incident shows that a rule here did not hold.

## Retention

Application logs are retained for 90 days and then permanently deleted. Database records for closed customer accounts are kept for 12 months so that billing disputes can be settled, after which they are anonymised. Analytics events are aggregated after 30 days and the raw events are removed. Support conversations are kept for 24 months. Any exception to these periods needs written approval from the engineering lead and must be recorded in the retention register, with a reason and an end date. Retention jobs run nightly, and a failed job pages the on-call engineer the same day, because data kept longer than promised is a breach of this policy.

## Access

Access to production data is granted by role, never by person. Engineers get read access to logs and metrics by default. Access to customer records needs a ticket that names the purpose, and it expires after seven days unless it is renewed. Shared accounts are not allowed, and every login uses single sign-on with a hardware second factor. Access reviews take place every quarter: each team lead confirms the list of people with production access, and anyone who has changed roles or left the company is removed within one working day. All reads of customer records are written to an audit log that engineers cannot edit.

## Backups

Production databases are backed up automatically every night, and a full snapshot is taken every Sunday. Backups are encrypted at rest and stored in a different region from the primary database. We keep daily backups for 35 days and weekly snapshots for 6 months. Once a quarter the on-call engineer restores the latest backup into an isolated environment and checks that the application starts and that row counts match. The result is recorded in the operations notebook. A backup that has never been restored is treated as missing, and a failed restore test is handled as a priority incident.

## Incidents

A suspected data incident is reported in the incidents channel as soon as it is noticed, and the on-call engineer opens a meeting record for it. The engineering lead decides the severity within one hour. Where personal data may have been exposed, the lead informs the data protection officer within 24 hours, and customers are told within 72 hours, as the law requires. During the incident the team writes down every decision with its reason. After the incident we hold a blameless review within five working days and publish the post-mortem, including the action items and their owners, to the team.
