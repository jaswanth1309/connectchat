package com.jaswanth.functionalchatapplication.maintenance;

import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.boot.ApplicationArguments;
import org.springframework.boot.ApplicationRunner;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.jdbc.core.namedparam.NamedParameterJdbcTemplate;
import org.springframework.stereotype.Component;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;

import java.util.*;
import java.util.regex.Pattern;

/** Temporary, explicitly armed startup maintenance. No HTTP endpoint or credentials. */
@Component
@ConditionalOnProperty(name="CONNECTCHAT_GUEST_CLEANUP_ENABLED", havingValue="1")
public class OneTimeGuestCleanup implements ApplicationRunner {
    private static final Logger LOG=LoggerFactory.getLogger(OneTimeGuestCleanup.class);
    private static final Pattern GUEST=Pattern.compile("Guest_[a-f0-9]{10}");
    private static final Map<String,String> FILTERS=new LinkedHashMap<>();
    static {
        FILTERS.put("refresh_token", "username IN (:targets)");
        FILTERS.put("chat_attachment", "sender IN (:targets) OR receiver IN (:targets)");
        FILTERS.put("message", "sender IN (:targets) OR receiver IN (:targets)");
        FILTERS.put("conversation", "user1 IN (:targets) OR user2 IN (:targets)");
        FILTERS.put("users", "username IN (:targets)");
    }
    private final NamedParameterJdbcTemplate jdbc;
    private final TransactionTemplate transaction;
    private final String targetCsv;

    public OneTimeGuestCleanup(NamedParameterJdbcTemplate jdbc, PlatformTransactionManager manager,
                               @Value("${CONNECTCHAT_GUEST_CLEANUP_TARGETS:}") String targetCsv) {
        this.jdbc=jdbc; this.transaction=new TransactionTemplate(manager); this.transaction.setTimeout(25);
        this.targetCsv=targetCsv;
    }

    @Override public void run(ApplicationArguments args) {
        try {
            Set<String> targets=new LinkedHashSet<>(Arrays.asList(targetCsv.split(",",-1)));
            if (targets.size()!=13 || targets.stream().anyMatch(n->!GUEST.matcher(n).matches()))
                throw new IllegalStateException("invalid approved target set");
            // Only the known production database is allowed. Never clean another service's database.
            String db=jdbc.getJdbcTemplate().queryForObject("SELECT current_database()",String.class);
            if (!"portfolio".equals(db)) throw new IllegalStateException("wrong database");
            Result result=clean(jdbc,transaction,targets,true);
            LOG.info("GUEST_CLEANUP_COMMITTED guestBefore={} guestAfter={} regularBefore={} regularAfter={} deleted={}",
                    result.guestBefore(),result.guestAfter(),result.regularBefore(),result.regularAfter(),result.deleted());
        } catch (RuntimeException ex) {
            // Do not print usernames, credentials or SQL parameter values; transaction rolls back.
            LOG.error("GUEST_CLEANUP_FAILED type={}",ex.getClass().getSimpleName());
        }
    }

    record Result(long guestBefore,long guestAfter,long regularBefore,long regularAfter,Map<String,Integer> deleted) {}
    record Snapshot(long regular,long guests,Map<String,Long> counts) {}

    static Result clean(NamedParameterJdbcTemplate jdbc, TransactionTemplate tx, Set<String> targets, boolean postgres) {
        if (targets.isEmpty() || targets.size()>13 || targets.stream().anyMatch(n->!GUEST.matcher(n).matches()))
            throw new IllegalArgumentException("invalid guest targets");
        Map<String,Object> params=Map.of("targets",List.copyOf(targets));
        return Objects.requireNonNull(tx.execute(status->{
            if(postgres){
                jdbc.getJdbcTemplate().execute("SET LOCAL lock_timeout='4s'");
                jdbc.getJdbcTemplate().execute("SET LOCAL statement_timeout='15s'");
                // This brief write lock prevents concurrent sends, refreshes and registrations while
                // the scope is checked and removed. A busy database causes rollback, not partial deletion.
                jdbc.getJdbcTemplate().execute("LOCK TABLE users,refresh_token,chat_attachment,message,conversation IN SHARE ROW EXCLUSIVE MODE");
            }
            Snapshot before=inspect(jdbc,params,targets);
            Map<String,Integer> deleted=new LinkedHashMap<>();
            FILTERS.forEach((table,filter)->{
                int count=jdbc.update("DELETE FROM "+table+" WHERE "+filter,params);
                if(count!=before.counts().get(table)) throw new IllegalStateException("unexpected deletion count");
                deleted.put(table,count);
            });
            Snapshot after=inspect(jdbc,params,targets);
            if(after.regular()!=before.regular() || after.guests()!=0 || after.counts().values().stream().anyMatch(n->n!=0))
                throw new IllegalStateException("verification failed; rollback");
            return new Result(before.guests(),after.guests(),before.regular(),after.regular(),deleted);
        }));
    }

    private static Snapshot inspect(NamedParameterJdbcTemplate jdbc,Map<String,Object> params,Set<String> targets){
        // Only guest-shaped names are read; no passwords, personal content or real usernames are logged.
        var candidates=jdbc.queryForList("SELECT username,provider FROM users WHERE username LIKE 'Guest_%'",Map.of());
        long guests=0;
        for(var row:candidates){
            String name=Objects.toString(row.get("username"),"");
            if(!GUEST.matcher(name).matches()) continue;
            if(!targets.contains(name)||!"LOCAL".equals(row.get("provider")))
                throw new IllegalStateException("unexpected guest scope; rollback");
            guests++;
        }
        long total=Objects.requireNonNull(jdbc.getJdbcTemplate().queryForObject("SELECT count(*) FROM users",Long.class));
        Map<String,Long> counts=new LinkedHashMap<>();
        FILTERS.forEach((table,filter)->counts.put(table,Objects.requireNonNull(
                jdbc.queryForObject("SELECT count(*) FROM "+table+" WHERE "+filter,params,Long.class))));
        if(counts.get("users")!=guests)throw new IllegalStateException("ambiguous account scope");
        return new Snapshot(total-guests,guests,counts);
    }
}
