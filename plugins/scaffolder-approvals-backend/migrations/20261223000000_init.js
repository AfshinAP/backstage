// @ts-check

/** @param {import('knex').Knex} knex */
exports.up = async function up(knex) {
  await knex.schema.createTable('approval_requests', table => {
    table.uuid('id').primary();
    table.string('task_id').notNullable().index();
    table.text('title').notNullable();
    table.string('template_ref');
    table.string('requested_by').notNullable().index();
    table.string('status').notNullable();
    table.boolean('allow_self_approval').notNullable();
    table.text('requirements').notNullable().comment('JSON');
    table.text('diffs', 'longtext').notNullable().comment('JSON');
    // ISO 8601 in UTC, so that all databases sort and compare them the same.
    table.string('created_at').notNullable().index();
    table.string('expires_at').notNullable();
    table
      .string('last_seen_at')
      .notNullable()
      .comment('When the task has last asked for the result');
  });
  await knex.schema.createTable('approval_approvers', table => {
    table.comment('Who can see a request, besides the user who made it');
    table
      .uuid('request_id')
      .notNullable()
      .references('id')
      .inTable('approval_requests')
      .onDelete('CASCADE');
    table.string('entity_ref').notNullable().index();
    table.primary(['request_id', 'entity_ref']);
  });
  await knex.schema.createTable('approval_decisions', table => {
    table
      .uuid('request_id')
      .notNullable()
      .references('id')
      .inTable('approval_requests')
      .onDelete('CASCADE');
    table.string('user_ref').notNullable();
    table.string('decision').notNullable();
    table.text('comment');
    table
      .text('requirements')
      .notNullable()
      .comment('JSON. Indexes of the requirements that the user approved for');
    table.string('created_at').notNullable();
    table.primary(['request_id', 'user_ref']);
  });
};

/** @param {import('knex').Knex} knex */
exports.down = async function down(knex) {
  await knex.schema.dropTable('approval_decisions');
  await knex.schema.dropTable('approval_approvers');
  await knex.schema.dropTable('approval_requests');
};
